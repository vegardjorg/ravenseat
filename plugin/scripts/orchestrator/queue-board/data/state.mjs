// =============================================================
// queue-board/data/state.mjs: the board's state, the data of GET /api/state (server only, never served).
//
// state() builds what the board draws (queueBoard.board on the queue, plus the mascot, the update banner, the base
// health, the push batch, the checks overview and marker, the switches and the "Not building" catalog), cached on a key
// of everything it reads, so a poll is cheap. Also here: the Checks report (`queue.mjs checks --json`, also GET
// /api/checks), the sensitive zones per task, and missionFor (the mission text, with the same link guard as /api/doc).
//
// Moved out of queue-board.mjs unchanged (SPLIT-1b). stateData(ctx) builds the functions once; the caches live in its
// closure. clearQuick() drops the state cache after a write, clearChecksReport() the Checks report, resetState() all of
// them (demo mode). The live paths and ctx.demoOn are getters on ctx; the other builders are reached through ctx.
//
// Used by: queue-board.mjs (builds ctx; write() and demo mode clear the cache), queue-board/api/ (views.mjs, tasks.mjs,
// settings.mjs, actions.mjs) and queue-board/data/statistics.mjs (sinceData counts the inbox).
// Tested in: lib/__tests__/queueBoardState.test.ts, boardUiInteract.test.ts, queueBoardDemo.test.ts and
// __tests__/redteam/rt23-board-guard.test.ts (the mission path guard).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
// cicd-RV76 (UXD-3 review gap L1): one stampOf for both data modules (time and size, NO_STAMP when missing).
import { NO_STAMP, stampOf } from './plans.mjs';
import { advReviewReader } from './advReview.mjs';
import { backupReader } from './backup.mjs';
import { routingNow } from './routing.mjs';
import { securityAuditReader } from './securityAudit.mjs';

const require = createRequire(import.meta.url);
const CS = require('../../lib/cloudSetup.js');
const T = require('../../lib/queueBoard.js');
const L = require('../../lib/queueLogic.js');
const S = require('../../lib/queueStatistics.js');
const FC = require('../../lib/queueForecast.js');
const KK = require('../../lib/queueConfig.js');
const M = require('../../lib/queueMascot.js');
const KAP = require('../../lib/queueCapacity.js');
const OW = require('../../lib/ownerWait.js');
const CATALOG = require('../../lib/catalog.js');
const NOT_BUILDING = require('../../lib/notBuilding.js');
const ZONES = require('../../lib/catalogZones.js');
const DOOR = require('../../lib/doorShow.js');
const G = require('../../lib/queueGit.js');
const MG = require('../../lib/mergeGuard.js');
const OFA = require('../../lib/ownedFilesAdd.js');
const AA = require('../../lib/autoAgreed.js');
const MP = require('../../lib/missionPath.js');
// A missing queue.json reads as an empty queue on the board (an empty board with the demo offer); a broken one throws.
const SF = require('../../lib/stateFile.js');
const PB = require('../../lib/stuckPiggyback.js');
const DSEEN = require('../../lib/decideSeen.js');
const KNOWN = require('../../lib/knownBugGate.js');
// UXD-3: away mode and its approved asks, the pulse's auto-transition log, the why-now and file grant lines of a question.
const AW = require('../../lib/awayMode.js');
const ALOG = require('../../lib/autonomyLog.js');
const DEC = require('../../lib/queueDecisions.js');
const DL = require('../../lib/decideLines.js');
const QACT = require('../../lib/questionActions.js');
const PGLANCE = require('../../lib/projectsGlance.js');
const SLEEP = require('../../lib/sleepGap.js');
const TT = require('../../lib/taskTypes.js');


/**
 * BOARD-GATE-LANES-2: the part of the gate lanes the board cache keys on: per lane, each holder and waiter as track, kind
 * and whole minute held or waited (the card's elapsed time then moves once a minute). Null lanes or the queue off: ''.
 * Pure.
 */
export function gateLanesKey(gl) {
  if (!gl || gl.enabled === false || !Array.isArray(gl.lanes)) return '';
  const min = (s, m) => {
    const sec = Number.isFinite(Number(s)) && s !== null ? Number(s) : Number.isFinite(m) ? m * 60 : null;
    return sec == null ? null : Math.floor(sec / 60);
  };
  return JSON.stringify(
    gl.lanes.map((l) => [
      l?.name ?? null,
      (l?.holders ?? []).map((h) => [h?.track ?? null, h?.kind ?? null, min(h?.ageSec, h?.ageMin)]),
      (l?.waiters ?? []).map((w) => [w?.track ?? null, w?.kind ?? null, min(w?.waitSec, w?.waitMin)]),
    ]),
  );
}

/**
 * What the board cache keys on for the fetched issues: GitHub's timer, the sources that are trusted, the hooks that are on (a plugin can be a source),
 * and the stamps (time and size) of the store and of GitHub's old file. No timer and no hook, or demo mode: '' (no file
 * is looked at). A hash, since it goes out in GET /api/state and a hook command can hold a secret.
 * @param {{ FOLDER: string, demoOn?: boolean }} ctx
 * @param {object} cfg the config read fresh
 */
export function issuesKeyOf(ctx, cfg) {
  if (ctx?.demoOn) return '';
  const GI = require('../../lib/githubIssues.js');
  const hooks = require('../../lib/issueSources.js').anyHooks(cfg) ? cfg.hooks : null;
  let on = false;
  try {
    on = GI.pollSetup(cfg).enabled;
  } catch {
    on = false; // error-ignored: a broken setting reads as off, as the panel does
  }
  if (!on && !hooks) return '';
  const stamp = (name) => stampOf(path.join(ctx.FOLDER, GI.BODY_DIR, name));
  const parts = JSON.stringify([on, cfg.issues?.poll?.interval ?? null, cfg.issues?.check?.trusted ?? null, hooks, stamp(require('../../lib/issueStore.js').STORE_FILE), stamp(GI.POLL_FILE)]);
  return crypto.createHash('sha256').update(parts).digest('hex');
}

/** How far back the auto-merges and auto-defers go to the board (the board shows today's, or the band's window). */
const AUTO_DAYS_MS = 7 * 86_400_000;

/**
 * UXD-3 (G-9): the pulse's auto-merges and auto-defers (auto-transitions.log.jsonl, lib/autonomyLog.js) as "Decided
 * for you" rows, newest first, at most `max`: kind merge (started) and defer (done). Pure on the rows and the queue.
 * @returns {{ source: 'auto', id: string, title: string|null, what: string, category: string, who: string, why: string,
 *   at: string, undo: string, undo_parts: object }[]}
 */
export function autoDecidedRows(rows, queue, { now = Date.now(), max = 50 } = {}) {
  const tasks = new Map((queue?.tasks ?? []).map((o) => [o.id, o]));
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const at = Date.parse(r?.time ?? '');
    if (!Number.isFinite(at) || at < now - AUTO_DAYS_MS || at > now + 60_000 || !r.task) continue;
    const merge = r.kind === 'merge' && r.outcome === 'started';
    const defer = r.kind === 'defer' && String(r.outcome ?? '').startsWith('done');
    if (!merge && !defer) continue;
    const o = tasks.get(r.task);
    out.push({
      source: 'auto',
      id: r.task,
      title: o?.title ?? null,
      what: o?.title ?? r.task,
      category: merge ? 'Auto-merge' : 'Auto-defer',
      who: 'Done by the pulse (autonomy.transitions)',
      why: merge ? 'merged without you' : `the L review items were deferred${String(r.outcome).length > 5 ? ` (${String(r.outcome).slice(6).trim()})` : ''}`,
      at: r.time,
      undo: DEC.undoText(o),
      undo_parts: DEC.undoParts(o),
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, max);
}

/**
 * UXD-3 (G-7): the why-now and file grant lines of the owner questions that have one ({ id: { whyNow, grant } }),
 * the same lines `ravenseat decide` prints. Pure.
 */
export function questionLinesOf(questions) {
  const out = {};
  for (const [id, q] of Object.entries(questions && typeof questions === 'object' && !Array.isArray(questions) ? questions : {})) {
    const whyNow = DL.whyNowOf(q);
    const grant = QACT.grantInfoLine(q);
    if (whyNow || grant) out[id] = { whyNow, grant };
  }
  return out;
}

/** BOARD-DECIDE-TIDY-1: the most rows "Earlier decisions" gets, and the longest text per field (the state stays small). */
export const EARLIER_MAX = 300;
const EARLIER_TEXT = 300;

/**
 * BOARD-DECIDE-TIDY-1: the answered questions for "Earlier decisions" on Decisions (board/decide.js earlierPart), newest
 * first: { id, at, question, answer, by, said }. Read from the queue's own resolutions (an answer is the log entry the
 * moment it is given, logged or not); the question text is one line, or null when the question is archived. Pure.
 */
export function earlierDecisionsOf(queue, { max = EARLIER_MAX } = {}) {
  const line = (x) => (x == null ? null : String(x).replace(/\s+/g, ' ').trim().slice(0, EARLIER_TEXT) || null);
  const res = queue?.resolutions && typeof queue.resolutions === 'object' ? queue.resolutions : {};
  const out = [];
  for (const [id, r] of Object.entries(res)) {
    if (!r || typeof r !== 'object' || r.answer == null) continue;
    out.push({
      id,
      at: typeof r.time === 'string' ? r.time : null,
      question: line(queue?.question?.[id]?.text),
      answer: line(r.answer),
      by: line(r.by),
      said: line(r.owner_said),
    });
  }
  return out.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')) || a.id.localeCompare(b.id)).slice(0, max);
}

/**
 * UXD-3 (G-5): away mode for the Decisions head: on (the switch, approvals.mode queue, or the night window) and how many
 * queued asks the owner answered "Run it" that wait for `away apply` (lib/awayMode.js applyPlan run). Pure on its inputs.
 */
export function awayView(away, asks, queue) {
  let ready = 0;
  try {
    ready = AW.applyPlan(asks ?? {}, queue).run.length;
  } catch {
    ready = 0; // error-ignored: display only
  }
  return { on: away?.on === true, why: away?.why ?? null, ready };
}

/**
 * GRANT-FILTER-2: what the board says about one task in review's protected files, with the same decision receive uses
 * (lib/grantDecision.js through lib/autoAgreed.js grantFor, while merge.autoAgreed is on).
 * - files: the changed protected paths only the owner can add (ownedFilesAdd.missingProtected with autoGrant), so a
 *   file the decision grants is never shown as owner-needed;
 * - granted: the automatic grants with their reason (ownedFilesAdd.autoGranted: the remarks, and the files added during
 *   the track that the decision grants);
 * - pending: the changed protected paths the decision grants that the task does not own yet (receive's AUTO-GRANT line).
 * @param {object} task
 * @param {string[]} changed the branch's changed paths
 * @param {{ tasks?: object[], protectedPaths?: string[], config?: object }} o
 * @returns {{ files: string[], granted: { path: string, reason: string }[], pending: { path: string, reason: string }[] }}
 */
export function reviewFiles(task, changed, { tasks = [], protectedPaths = [], config = {} } = {}) {
  const autoGrant = AA.on(config) ? AA.grantFor(task, { config, protectedPaths }) : null;
  const files = OFA.missingProtected(task, changed, { tasks, protectedPaths, autoGrant });
  const granted = OFA.autoGranted(task, { protectedPaths, autoGrant });
  const pending = [];
  if (autoGrant)
    for (const p of OFA.missingProtected(task, changed, { tasks, protectedPaths })) {
      const why = autoGrant(p);
      if (why && !granted.some((g) => g.path.toLowerCase() === p.toLowerCase())) pending.push({ path: p, reason: why });
    }
  return { files, granted, pending };
}

/** The time of the remark that granted `p` automatically (its leading ISO time), or null. */
function grantTime(task, p) {
  const key = String(p).toLowerCase();
  for (const r of task?.remarks ?? []) {
    if (!OFA.grantedOf({ remarks: [r] }).some((g) => g.path.toLowerCase() === key)) continue;
    const at = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s/.exec(String(r))?.[1];
    if (at && Number.isFinite(Date.parse(at))) return at;
  }
  return null;
}

/**
 * GRANT-FILTER-2: the automatic grants of one task in review as "Decided for you" rows (the board's Decisions view,
 * queue-board/board/decide.js decidedForYouPart), each with the reason and how to take it back. Display only: never
 * counted as waiting on the owner.
 * @param {object} task
 * @param {{ granted?: { path: string, reason: string }[], pending?: { path: string, reason: string }[] }} r reviewFiles
 */
export function grantRows(task, { granted = [], pending = [] } = {}, { ravenseat = 'ravenseat', now = Date.now() } = {}) {
  if (!task?.id) return [];
  const fallback = [task.delivered_at, task.started].find((x) => typeof x === 'string' && Number.isFinite(Date.parse(x))) ?? new Date(now).toISOString();
  const owned = (task.owned_files ?? []).map(String);
  const row = (g, what, undo_parts) => ({
    source: 'auto-grant',
    id: task.id,
    title: task.title ?? null,
    what,
    category: 'Files',
    who: 'Granted by auto-grant (lib/grantDecision.js)',
    why: g.reason || 'plausible for the task',
    at: grantTime(task, g.path) ?? fallback,
    undo: [undo_parts.when, undo_parts.cli].filter(Boolean).join(': '),
    undo_parts,
  });
  const out = [];
  for (const g of granted) {
    const rest = owned.filter((e) => e.toLowerCase() !== g.path.toLowerCase());
    out.push(
      row(g, `may change ${g.path} without you`, {
        when: 'not merged',
        cli: rest.length ? `${ravenseat} edit ${task.id} --files ${rest.join(',')}` : null,
        note: rest.length ? 'the task keeps its other files' : 'it is the only file the task owns',
      }),
    );
  }
  for (const g of pending)
    out.push(
      row(g, `may add ${g.path} without you (not added yet)`, {
        when: 'not added yet, nothing to undo',
        cli: null,
        note: `add it with ${ravenseat} edit ${task.id} --add-files ${g.path}; the merge stops until then`,
      }),
    );
  return out;
}

/** stateData(ctx): the builders bound to the server's context, with their caches in this closure. */
export function stateData(ctx) {
  const { CONFIG, FEATURES, MAIN_TREE, ROOT, BASE, TITLE, MASCOT_MODE, MASCOT_FILE } = ctx;

  /**
   * The accepted zones per task for the board (PG-5), or null when no zone exists. The board reads
   * no mission files: the inline mission and the description stand in for the mission text.
   */
  function zonesNow() {
    if (ctx.demoOn) return null; // the demo has no catalog, and the real one is never read for it
    const zf = ZONES.zonesOnDisk({ root: MAIN_TREE, dataFolder: ctx.FOLDER });
    if (zf.empty) return null;
    return (o) => {
      const inline = typeof o.mission === 'string' && !/\.md$/i.test(o.mission.trim()) ? o.mission : '';
      return zf(o, { missionText: [inline, o.description ?? ''].filter(Boolean).join('\n') });
    };
  }

  // ---- Owned files a delivery needs (OF-2) ---------------------------------------------------------------------------
  // Per task in review: the protected paths its branch changes without owning them, the same question receive asks
  // (cli/merge/receive.mjs, ownedFilesAdd.receiveLines on `git diff --name-only --no-renames <base>...<branch>`). The
  // diff is cached on the base and branch commits, so a poll only asks git rev-parse. Demo mode has no git: empty.
  const realGitRead = G.makeGit(ctx.REAL?.GIT_ROOT ?? ctx.GIT_ROOT);
  const advReviewNow = advReviewReader(); // data/advReview.mjs; never asks git in demo mode
  const backupNow = backupReader(); // data/backup.mjs; reads nothing in demo mode
  const securityAuditNow = securityAuditReader(); // data/securityAudit.mjs; reads nothing in demo mode
  const BRANCH_OK = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/;
  let changedCache = new Map();
  /**
   * For the tasks in review: missing, [{ id, files }] for those whose branch changes protected paths only the owner can
   * add; grants, their automatic grants as "Decided for you" rows (GRANT-FILTER-2, reviewFiles and grantRows).
   */
  function missingFilesNow(queue, fresh) {
    const none = { missing: [], grants: [] };
    if (ctx.demoOn) return none;
    const tasks = queue.tasks ?? [];
    const review = tasks.filter((o) => o?.status === 'review' && o.id);
    if (!review.length) return none;
    const config = fresh ?? CONFIG;
    const protectedPaths = MG.withPaths(config?.protectedPaths ?? CONFIG.protectedPaths);
    // The grants in the remarks show even when git cannot answer (the branch is gone, no base head).
    const grants = [];
    const head = (ref) => String(realGitRead(['rev-parse', '-q', '--verify', ref]) ?? '').trim() || null;
    const baseHead = head(`refs/heads/${BASE}`) ?? head(BASE);
    const next = new Map();
    const out = [];
    for (const o of review) {
      const changedFor = () => {
        if (!baseHead) return null;
        const branch = ctx.branchFor(o);
        if (!BRANCH_OK.test(branch) || branch.includes('..')) return null;
        const tip = head(`refs/heads/${branch}`);
        if (!tip) return null;
        const key = `${baseHead}...${tip}`;
        let changed = changedCache.get(key);
        if (!changed) {
          const raw = realGitRead(['diff', '--name-only', '--no-renames', key]);
          if (raw == null) return null;
          changed = String(raw).split(/\r?\n/).filter(Boolean);
        }
        next.set(key, changed);
        return changed;
      };
      const changed = changedFor();
      const r = reviewFiles(o, changed ?? [], { tasks, protectedPaths, config });
      grants.push(...grantRows(o, r));
      if (changed && r.files.length) out.push({ id: o.id, files: r.files });
    }
    changedCache = next;
    return { missing: out, grants };
  }

  /** The summary the mascot fills its placeholders from (queueMascot.numbers). null on error (the mascot skips numbers). */
  function mascotNumbers(queue) {
    try {
      const events = ctx.usage();
      // Only with a calibrated weekly quota (queue.mjs capacity) or Claude's own reading (QUOTA-REAL-1: it wins);
      // otherwise {p}, {pq} and "quota-90" are skipped. QUOTA-LABEL-1: the label and the 5-hour window go with it.
      const calibrated = queue.capacity?.usd_per_100 != null || queue.capacity?.calibrations?.length;
      let quota = M.quotaFromForecast(null);
      try {
        quota = M.quotaFromForecast(KAP.forecast({ queue, events, observed: KAP.readObserved(ctx.FOLDER) }), { calibrated });
      } catch {
        // error-ignored: no forecast, so no quota numbers (the phrases that need them are skipped)
      }
      return M.numbers(queue, { events, ...quota });
    } catch {
      return null;
    }
  }

  // ---- The checks overview (`queue.mjs kickstart --json`, lib/kickstart.js) --------------------------------------------
  // It reads git and the files, so it runs in the background and the board shows the last answer. U4 (audit P1-2): it
  // used to spawn every minute whatever happened; now at most once a minute only when its inputs moved (the queue file's
  // time, the settings, the uncommitted files and the pushed head), and otherwise once every 10 minutes. BOARD-POLL:
  // kickstart's own key is narrower (kickstartInputKey); checksInputKey stays for the Checks marker.
  const CHECKS_EVERY_MS = 60_000;
  const CHECKS_IDLE_MS = 600_000;
  let checksCache = { time: 0, data: null, running: false, key: null };
  /** What kickstart and checks read, as one key: the queue file's time, the settings, the uncommitted files, the pushed head. */
  const checksInputKey = (fresh, mtime, g) =>
    JSON.stringify([mtime ?? null, fresh ?? null, g?.uncommitted ?? null, g?.pushedHead ?? null]);
  /**
   * BOARD-POLL (load review 10.12): the key for kickstart alone is what it reads, not the whole queue file and every
   * uncommitted path. In a busy queue those move every minute, so the old key still ran a full `kickstart --json` each
   * minute. From the queue: the KS-* tasks' states and the known-bug gate numbers (cli/kickstart.mjs steps, knownBugs).
   * From the tree: the uncommitted files kickstart can see (root files, root dot folders such as .github, manifests and
   * secret-like names; KICKSTART_FILE). The settings and the pushed head as before. Anything else (a commit) is caught
   * by the 10-minute refresh.
   */
  const KICKSTART_FILE =
    /^[^/]+$|^\.[^/]+\/|(^|\/)(package\.json|pyproject\.toml|setup\.(py|cfg)|requirements[^/]*\.txt|go\.mod|Cargo\.toml|pom\.xml|build\.gradle[^/]*|[^/]+\.(csproj|fsproj|sln|p12|pfx|pem|key)|\.env[^/]*|id_(rsa|dsa|ecdsa|ed25519)|[^/]*(credentials|client_secret|service[-_]?account)[^/]*\.json)$/i;
  function kickstartInputKey(fresh, mtime, g) {
    let fromQueue;
    try {
      const tasks = queueOnMtime(mtime).tasks ?? [];
      fromQueue = [
        tasks.filter((o) => /^KS-/.test(String(o?.id ?? ''))).map((o) => [o.id, o.status ?? null]),
        KNOWN.summary(tasks, KNOWN.modeOf(fresh)),
      ];
    } catch {
      fromQueue = mtime ?? null; // error-ignored: an unreadable queue falls back to its file time
    }
    const files = (g?.uncommitted ?? []).map((p) => String(p).replace(/\\/g, '/')).filter((p) => KICKSTART_FILE.test(p)).sort();
    return JSON.stringify([fromQueue, fresh ?? null, files, g?.pushedHead ?? null]);
  }
  function checksNow(inputKey) {
    if (ctx.demoOn) return null; // kickstart reads the repo: never in the demo
    const since = Date.now() - checksCache.time;
    if (checksCache.running || since <= CHECKS_EVERY_MS) return checksCache.data;
    if (checksCache.time && inputKey === checksCache.key && since <= CHECKS_IDLE_MS) return checksCache.data;
    checksCache.running = true;
    ctx.queueMjs(['kickstart', '--json']).then((r) => {
      let data = null;
      try {
        const j = r.ok ? JSON.parse(r.out) : null;
        data = j && { steps: j.steps.map(({ key, state, title, why, how }) => ({ key, state, title, why, how })), next: j.next, knownBugs: j.knownBugs };
      } catch {
        /* no overview this round */
      }
      checksCache = { time: Date.now(), data, running: false, key: inputKey };
    });
    return checksCache.data;
  }

  /**
   * The "Not building" entries of the main tree's catalog (roadmap 0f) and a key for the state cache: the names and
   * times of the decisions folder and of the owner's record. Read only, and [] on any trouble (the view is display only).
   */
  let notBuildingCache = { key: null, list: [] };
  function notBuildingNow() {
    // The catalog is the real project's (MAIN_TREE): the demo shows none.
    if (ctx.demoOn) return { key: 'demo', list: [], groups: [] };
    try {
      const dir = CATALOG.dirIn(MAIN_TREE);
      const ledgerFile = path.join(ctx.FOLDER, CATALOG.LEDGER_FILE);
      const stamp = (f) => {
        try {
          return fs.statSync(f).mtimeMs;
        } catch {
          return 0; // error-ignored: a missing file is part of the key as 0
        }
      };
      let names = [];
      try {
        names = fs.readdirSync(path.join(dir, 'decisions')).sort();
      } catch {
        names = []; // error-ignored: no catalog, no entries
      }
      const key = JSON.stringify([names.map((n) => [n, stamp(path.join(dir, 'decisions', n))]), stamp(ledgerFile)]);
      if (key === notBuildingCache.key) return notBuildingCache;
      let ledger = CATALOG.emptyLedger();
      try {
        ledger = CATALOG.parseLedger(fs.readFileSync(ledgerFile, 'utf8'));
      } catch {
        ledger = CATALOG.emptyLedger(); // error-ignored: no record means every entry is unconfirmed
      }
      const cat = CATALOG.readCatalog(dir);
      // groups: the other entries by kind (roadmap 0å KD-0, lib/catalog.js boardGroups), for "Project catalog" in Decisions.
      notBuildingCache = { key, list: NOT_BUILDING.boardEntries(cat, ledger), groups: CATALOG.boardGroups(cat, ledger) };
      return notBuildingCache;
    } catch (e) {
      console.error(`the "not building" list failed: ${e?.message ?? e}`);
      return { key: 'error', list: [], groups: [] };
    }
  }

  // ---- The parsed queue, kept on its file time (U4, audit P1-2) ---------------------------------------------------------
  // checksPanelNow and limitHintNow run on every poll, before the state cache is checked; they used to parse queue.json
  // each (two full JSON.parse every 15 s with nothing changed). They read it here, parsed again only when the file time
  // moves. The full build reads it fresh and leaves its parse here. A missing file (time 0) is never kept.
  let parsedQueue = { mtime: null, queue: null };
  function queueOnMtime(mtime) {
    if (mtime && parsedQueue.mtime === mtime && parsedQueue.queue) return parsedQueue.queue;
    const queue = SF.readQueueOrEmpty(ctx.FILE);
    parsedQueue = { mtime: mtime || null, queue };
    return queue;
  }

  /**
   * AUD-B4-4: the parts of the state that change with no write to queue.json (the clock, the worktrees, two small
   * files), read on every poll from the queue parsed on its file time. Each is cached in tracks.mjs or reads one small
   * file. An unreadable queue gives empty lists (the full build then reads it again and reports as before).
   */
  function liveNow(mtime) {
    let queue;
    try {
      queue = queueOnMtime(mtime);
    } catch {
      return { silent: [], spinning: [], withoutAgent: [], approval: [], toolTrouble: [], night: false };
    }
    const silent = ctx.silentNow(queue);
    return {
      silent,
      spinning: ctx.spinningNow(queue, silent),
      withoutAgent: ctx.withoutAgentNow(queue),
      approval: ctx.approvalNow(queue),
      toolTrouble: ctx.toolTroubleNow(queue),
      night: L.nightGuard(queue).stop === true,
    };
  }

  /** The Checks tab's switch. Unreadable queue: on, so the tab is not lost to a passing read error. */
  function checksPanelNow(mtime) {
    try {
      return require('../../lib/guidance.js').checksPanelOn(queueOnMtime(mtime));
    } catch {
      return true;
    }
  }

  // ---- The Checks tab (`queue.mjs checks --json`, lib/checksCatalog.js) ---------------------------------------------------
  // Runs when the tab asks, at most once a minute unless the tab asks for a fresh one (Read again, after a write).
  let checksReport = { time: 0, report: null };
  async function checksReportNow(fresh) {
    if (!fresh && checksReport.report && Date.now() - checksReport.time < 60_000) return { ok: true, report: checksReport.report };
    const r = await ctx.queueMjs(['checks', '--json']);
    if (!r.ok) return { ok: false, message: r.error || r.out || 'ravenseat checks failed' };
    try {
      const answer = JSON.parse(r.out);
      // Switched off, the answer is {off:true}: no report, so the view has nothing to draw while the tab goes away.
      const report = answer.off ? null : answer;
      checksReport = { time: Date.now(), report };
      return { ok: true, report };
    } catch {
      return { ok: false, message: 'ravenseat checks gave an answer that could not be read' };
    }
  }

  /**
   * The red marker on the Checks tab: an open suggestion with high priority, unless checksPanel.marker is off. The report is
   * read in the background, so the state never waits for it; null until the first answer. U4 (audit P1-2): at most every
   * two minutes and only when its inputs moved (checksInputKey), otherwise every 10 minutes; a failed read waits too.
   */
  let markerRunning = false;
  let markerTry = { time: 0, key: null };
  function checksMarkerNow(panelOn, inputKey) {
    if (!panelOn || ctx.demoOn) return false; // no background checks run in the demo
    const since = Date.now() - Math.max(checksReport.time, markerTry.time);
    const moved = !checksReport.report || inputKey !== markerTry.key;
    if (!markerRunning && since > 120_000 && (moved || since > CHECKS_IDLE_MS)) {
      markerRunning = true;
      markerTry = { time: Date.now(), key: inputKey };
      checksReportNow(false)
        .catch(() => null)
        .finally(() => {
          markerRunning = false;
        });
    }
    const r = checksReport.report;
    return r ? r.marker !== false && (r.important ?? 0) > 0 : null;
  }

  /**
   * LG-1: the over-time hint's short form for the status line (lib/limitHint.js overTimeHint over the cached time log
   * rows: the load rows of fill and pulse and the gate rows), or null. Never throws: no hint then.
   */
  function limitHintNow(mtime) {
    try {
      const log = ctx.timeLogRows();
      const rows = [...(log.events ?? []).filter((r) => r?.event === 'load'), ...(log.gates ?? [])];
      const queue = queueOnMtime(mtime);
      const queueOwn = L.allSlotsFreeMemoryFor(queue) !== undefined;
      return require('../../lib/limitHint.js').overTimeHint(rows, { queueOwn })?.board ?? null;
    } catch {
      return null; // error-ignored: a hint only
    }
  }

  // ---- The state (cheap: rebuilt only when queue.json, git status or the logo has changed) -----------------------------
  // git status is read again every minute; the state is rebuilt when what it found changes (AUD-B4-4), when a live list
  // or the night pause changes, and otherwise every CLOCK_STEP_MS for the parts that only follow the clock.
  let quick = null;
  /** UXD-3: the auto-transition log's rows, read again only when the file's time changes (it may hold 2 MB). */
  let autoLogCache = { stamp: null, rows: [] };
  /** The pulse's auto-merges and auto-defers for "Decided for you" (autoDecidedRows); [] when the log cannot be read. */
  function autoRowsNow(queue) {
    try {
      const stamp = stampOf(path.join(ctx.FOLDER, ALOG.LOG_FILE));
      if (autoLogCache.stamp !== stamp) autoLogCache = { stamp, rows: stamp !== NO_STAMP ? ALOG.readRows(ctx.FOLDER) : [] };
      return autoDecidedRows(autoLogCache.rows, queue, { now: ctx.now?.() ?? Date.now() });
    } catch {
      return []; // error-ignored: display only, `ravenseat autonomy` names a log it cannot read
    }
  }
  /** AUD-B4-4: how often the state is built again with nothing changed, for the clock-only parts (aging, deadlines). */
  const CLOCK_STEP_MS = 600_000;
  /**
   * STATS-INSTANT-2: the statistics for the daily budget ({ version, data } with data.keyFigures.usageToday): the last
   * answer built, never a build on this poll (a fresh one runs in the background and its new version rebuilds the state
   * on a later poll). Null until the first build is in: today's usage then counts as 0 for those few seconds.
   * ctx.statistics() when the context has no statisticsLast (a test's context).
   */
  function budgetStatistics() {
    return typeof ctx.statisticsLast === 'function' ? ctx.statisticsLast() : ctx.statistics();
  }
  function state() {
    const fresh = KK.config({ fresh: true }); // the gear changes it through the CLI, so the file is what counts
    const mtime = SF.mtimeOrZero(ctx.FILE);
    const g = ctx.uncommitted();
    const logo = ctx.findLogo() != null;
    const mascotFile = MASCOT_MODE !== 'off' && ctx.isFile(MASCOT_FILE);
    // STATS-INSTANT-2: the first state warms the Statistics tab's default window in the background (no-op after that).
    ctx.statisticsWarm?.();
    // With a daily quota, "Next up" needs today's usage (the time log, via the cached statistics).
    const stat = quick?.budget ? (budgetStatistics()?.version ?? null) : null;
    const update = ctx.updateNotice();
    const updateKey = JSON.stringify(update);
    // The base health: the file's time and the base tip (read with git status, at most once a minute) are in the key.
    const baseHealth = ctx.baseHealthNow();
    const pushBatch = ctx.pushBatchNow(baseHealth);
    // The Checks tab's switch (lib/guidance.js checksPanelOn: its own setting, otherwise the guidance). Off: no overview, so
    // the status line and the first-run card have nothing to say.
    const checksPanel = checksPanelNow(mtime);
    const checksKey = checksInputKey(fresh, mtime, g);
    const checks = checksPanel ? checksNow(kickstartInputKey(fresh, mtime, g)) : null;
    const checksMarker = checksMarkerNow(checksPanel, checksKey);
    // LG-1: a ceiling (memory, maxConcurrent, gate slots) that held work back in K of the last N rounds, as one short
    // line for the status line with the command that changes it (lib/limitHint.js), or null.
    const limitHint = limitHintNow(mtime);
    // JAM-9c, PULSE-SELF-1: a rescue or away loop somebody started that has stopped (lib/stuckPiggyback.js boardLine),
    // "Pulse stopped: the rescue loop has not run for 2 h; ..." for the status line, or null. At most three small file
    // reads per state; its age text is in the key, so the line follows the clock and goes away when the loop ticks or ends.
    const stuckPulse = PB.boardLine(ctx.FOLDER, { cfg: fresh });
    const baseKey = JSON.stringify([baseHealth, pushBatch, checks, checksPanel, checksMarker, limitHint, stuckPulse]);
    // Is a `ravenseat wait` listening (its heartbeat is fresh)? Read every time, so the line flips without a queue change.
    const listening = OW.heartbeatState(ctx.FOLDER).listening;
    // The Timeline tab (T-A: board.timeline): read fresh and part of the cache key, so a change in the gear reaches the
    // open board on its next poll without a restart.
    const timeline = KK.boardTimeline(fresh);
    const displayKey = JSON.stringify(timeline);
    // catalog.captureAnswers (roadmap 0z Z-A): read fresh and part of the cache key like the Timeline, so `settings set`
    // shows or hides "Keep as design choice" on the next poll.
    const captureAnswers = CATALOG.setupOf(fresh).captureAnswers;
    // The "Not building" list (roadmap 0f): the decisions folder's names and times and the owner's record are the key,
    // so a new draft or an accept shows on the next poll.
    const notBuilding = notBuildingNow();
    // mergeDanger.show (lib/doorShow.js): read fresh and part of the key; off hides a stored door and blast radius.
    const doorOn = DOOR.on(fresh);
    // U4: the cards marked Seen (`ravenseat decide --seen`, lib/decideSeen.js) leave the inbox; the file's time is in the key.
    const seenStamp = ctx.demoOn ? 0 : DSEEN.seenStamp(ctx.FOLDER);
    // UXD-3: away mode (the switch, the mode, the night window) and the asks file's time, and the auto-transition log's
    // time, are in the key, so "N approved ready" and an auto-merge show on the next poll. Never in demo mode.
    const awayNow = ctx.demoOn ? { on: false, why: null } : AW.awayFor(fresh, ctx.FOLDER);
    const awayKey = JSON.stringify([awayNow.on, awayNow.why, ctx.demoOn ? 0 : stampOf(path.join(ctx.FOLDER, AW.ASKS_FILE))]);
    const autoStamp = ctx.demoOn ? 0 : stampOf(path.join(ctx.FOLDER, ALOG.LOG_FILE));
    // What issuesKeyOf looks at is in the key and in the data, so a finished background fetch, an import, a Dismiss or a
    // Later gives a new state version and the board's issues line fetches /api/issues again on the next poll
    // (board/decide.js getIssuesPanel, once per version).
    const issuesKey = issuesKeyOf(ctx, fresh);
    // ADV-REVIEW-2: the adversarial review (data/advReview.mjs, cached there): all of it is in the key and in the data,
    // so the counter follows the commits and a running review on the next poll.
    const advReview = advReviewNow({
      folder: ctx.FOLDER,
      config: fresh,
      base: BASE,
      git: realGitRead,
      demo: ctx.demoOn === true,
      now: Date.now(),
      readLog: () => require('../../lib/findingLog.js').read(null, { includeArchive: true }).rows,
      task: (id) => (queueOnMtime(SF.mtimeOrZero(ctx.FILE)).tasks ?? []).find((o) => o.id === id) ?? require('../../lib/queueArchive.js').lookup(ctx.FOLDER, id),
    });
    const advReviewKey = JSON.stringify(advReview);
    // ROUTE-BOARD-1: who does what, from the config alone: a change made in the chat shows on the next poll.
    const routing = routingNow(fresh);
    const routingKey = JSON.stringify(routing);
    // The task types of the user and of the plugins that are on, in the key in the same way (their switches are in queue.json).
    const typesKey = TT.hasTypes(fresh) ? JSON.stringify(TT.choices({ cfg: fresh })) : 'null';
    // AU-4: the last security audit, in the key and in the data in the same way.
    const securityAudit = securityAuditNow({ folder: ctx.FOLDER, demo: ctx.demoOn === true });
    const securityAuditKey = JSON.stringify(securityAudit);
    // The backup (a few small files), in the key and in the data in the same way.
    const backup = backupNow({ folder: ctx.FOLDER, demo: ctx.demoOn === true });
    const backupKey = JSON.stringify(backup);
    // PROJECTS-GLANCE-1: the other projects' own summaries (a few small files, read only), in the key and in the data, so
    // a new question there shows on the next poll. Never in demo mode. ctx.machineDir: a test's folder.
    const otherProjects = ctx.demoOn
      ? []
      : PGLANCE.readOthers({ dir: typeof ctx.machineDir === 'string' ? ctx.machineDir : SLEEP.machineDir(), folder: MAIN_TREE, config: fresh, now: ctx.now?.() ?? Date.now() });
    const otherProjectsKey = JSON.stringify(otherProjects);
    // AUD-B4-4: the key holds what git status found, never when it was read (tracks.mjs stamps a new time on every
    // 60 s read even when nothing changed, so an idle board rebuilt everything each minute). The live lists the cards
    // show (silent, spinning, no agent, permission waits, tool trouble; each cached or one small file) and the night
    // pause are read on every poll from the queue parsed on its file time and are part of the key, so they still show
    // within a minute. Everything else that follows the clock (aging marks, focus deadlines, the review progress)
    // follows a 10-minute step.
    const gitKey = JSON.stringify([g.uncommitted, g.pushedHead, g.sincePush, g.error]);
    const live = liveNow(mtime);
    // BOARD-GATE-LANES-2 (review 18.12 #2 H2): the machine queue's gate lanes (lib/pulseRuns.js gateLanes, a few small
    // lock folders) are read on every poll and part of the key, so a gate that starts, moves or ends shows on the next
    // poll. The key holds who runs or waits and the whole minute, not the seconds: a running gate rebuilds the board once
    // a minute, not every poll. Never in demo mode (the demo has no machine queue). ctx.gateLanesNow: a test's lanes.
    const gateLanes = ctx.demoOn ? null : typeof ctx.gateLanesNow === 'function' ? ctx.gateLanesNow() : require('../../lib/pulseRuns.js').gateLanes();
    const liveKey = JSON.stringify([live.silent, live.spinning, live.withoutAgent, live.approval, live.toolTrouble, live.night, gateLanesKey(gateLanes)]);
    // ctx.now: a test's clock; the server passes none.
    const clockStep = Math.floor((ctx.now?.() ?? Date.now()) / CLOCK_STEP_MS);
    if (
      quick &&
      quick.seenStamp === seenStamp &&
      quick.awayKey === awayKey &&
      quick.autoStamp === autoStamp &&
      quick.issuesKey === issuesKey &&
      quick.advReviewKey === advReviewKey &&
      quick.routingKey === routingKey &&
      quick.typesKey === typesKey &&
      quick.securityAuditKey === securityAuditKey &&
      quick.backupKey === backupKey &&
      quick.otherProjectsKey === otherProjectsKey &&
      quick.notBuildingKey === notBuilding.key &&
      quick.doorOn === doorOn &&
      quick.listening === listening &&
      quick.displayKey === displayKey &&
      quick.captureAnswers === captureAnswers &&
      quick.mtime === mtime &&
      quick.updateKey === updateKey &&
      quick.baseKey === baseKey &&
      quick.gitKey === gitKey &&
      quick.liveKey === liveKey &&
      quick.clockStep === clockStep &&
      quick.logo === logo &&
      quick.mascotFile === mascotFile &&
      quick.stat === stat
    )
      return quick;
    const queue = DOOR.hideStored(SF.readQueueOrEmpty(ctx.FILE), fresh);
    const branches = {};
    for (const o of queue.tasks ?? []) {
      if (o.status !== 'picked') continue;
      const branch = ctx.branchFor(o);
      branches[branch] = ctx.branchInfo(branch);
    }
    const budget = queue.limits?.dailyBudget != null;
    const s = budget ? budgetStatistics() : null;
    // The board shows the queue as if done focus stages were already taken out (queueLogic.focusWithoutDone; nothing
    // is written, that is done by queue.mjs focus clean and receive/set/fill). The whole board is computed on the same
    // focus, so the stage numbers on the cards match the focus line.
    let focusEval = null;
    let showQueue = queue;
    try {
      const fe = L.focusWithoutDone(queue);
      focusEval = new Map(fe.evaluation.map((t) => [t.stage, t]));
      if (fe.focus) showQueue = { ...queue, focus: fe.focus };
    } catch (e) {
      console.error(`the focus evaluation failed: ${e?.message ?? e}`);
    }
    // One copy with the archive's done tasks (archiveDoneAfterDays) for the age limits and the forecast: read only, never
    // written back. The forecast's focus is the one the board shows.
    const withOld = require('../../lib/queueArchive.js').withArchive(queue, ctx.FOLDER);
    const forecast = ctx.boardForecast({ ...withOld, focus: showQueue.focus });
    const reviewFilesNow = missingFilesNow(queue, fresh);
    const data = {
      ...T.board(showQueue, {
        captureAnswers,
        zonesFor: zonesNow(),
        uncommitted: g.uncommitted,
        branches,
        branchPrefix: ctx.BRANCH_PREFIX,
        // Aging work against p85 for the class, with the archive's done tasks (archiveDoneAfterDays; audit 11.12).
        ageLimits: S.ageBounds(withOld),
        // SILENT tracks (the badge on the card; cached 60 s).
        silent: live.silent,
        // SPINNING tracks (a Decisions card after an hour; cached 60 s, as the silent ones).
        spinning: live.spinning,
        // "reviews k/n" on a card in Review: the merge gate's verdict (cached on the agents and the receive).
        reviews: ctx.reviewsNow(queue),
        withoutAgent: live.withoutAgent,
        // Tracks that stand still on a permission prompt (not cached: one small file, and the card should go at once).
        approval: live.approval,
        // Tracks that auto mode refused, or that fail the same tool again and again (one small file, not cached either).
        toolTrouble: live.toolTrouble,
        gateLanes,
        // OF-2: deliveries that change protected paths they do not own (a Decisions card with one Approve each).
        // GRANT-FILTER-2: a path the grant decision grants is not on it.
        missingFiles: reviewFilesNow.missing,
        baseRed: baseHealth?.status === 'red',
        dailyUsage: s?.data?.keyFigures?.usageToday,
        // Suitability with the same rules as queue.mjs cloud-package (queueLogic.cloudSuitable).
        cloud: {
          pushedHead: g.pushedHead,
          changed: [...g.sincePush, ...g.uncommitted],
          mission: missionFor,
        },
      }),
      gitError: g.error,
      logo,
      // The mascot: the mode, whether the phrase file exists (the board fetches /mascot again when it appears), and the
      // numbers for the placeholders. With mode off nothing is computed.
      mascot: { mode: MASCOT_MODE, file: mascotFile },
      mascotNumbers: MASCOT_MODE === 'off' ? null : mascotNumbers(queue),
      title: TITLE,
      baseBranch: BASE,
      // The update banner (lib/queueUpdate.js): null, or a newer version and/or "run ravenseat setup --settings".
      update,
      // The base branch's health (lib/baseHealth.js boardHealth): null when the base gate is off; the status line shows it.
      baseHealth,
      // LG-1: a ceiling that held work back in K of the last N rounds, with the command (null = none); the status line.
      limitHint,
      // JAM-9c: a started rescue or away loop that has stopped (null = none was started, or it runs or has ended); the status line.
      stuckPulse,
      sweep: require('../../lib/queueSweep.js').sweepFindings(queue, { blockerParts: () => [] }).filter((f) => f.kind === 'dependency-cycle' || f.kind === 'dead-dependency'),
      // The push batch (lib/pushBatch.js boardBatch): "4 of 10 tasks, NOT YET"; null without a remote ref.
      pushBatch,
      // The checks overview: the steps of `ravenseat kickstart`; null until the first answer is in.
      checks,
      // Does the Checks tab show (`ravenseat checks on|off`)?
      checksPanel,
      // The red dot on the Checks tab (a high suggestion is open; `ravenseat checks marker off` hides it).
      checksMarker,
      // The module switches (lib/queueConfig.js features): the board hides the tabs, buttons and rows of those that are off.
      // The cloud switch is read fresh, so the gear can turn it on without a restart. The other modules are read at start.
      features: { ...FEATURES, cloud: KK.featureOn('cloud', fresh) },
      cloudSettings: CS.cloudSettingsView(fresh.cloud)
        .filter((s) => s.inGear !== false)
        .map(({ key, label, kind, choices, value, help }) => ({ key, label, kind, choices, value, help })),
      // The forecast box in the Focus view (lib/queueForecast.js, a fixed seed so the version stays stable).
      forecast: FC.archiveUnread(queue, withOld, ctx.FOLDER) ? FC.withoutArchive(forecast) : forecast,
      // `ravenseat wait` runs and will start an orchestrator turn when the owner acts (lib/ownerWait.js heartbeatState).
      listening,
      // The Timeline tab: shown or not (lib/queueConfig.js boardTimeline).
      boardTimeline: timeline,
    };
    if (seenStamp) data.inbox = DSEEN.hideSeen(data.inbox, DSEEN.readSeen(ctx.FOLDER), require('../../lib/queueDecisions.js'));
    // GRANT-FILTER-2: the automatic file grants of the tasks in review under "Decided for you", with the reason and how
    // to take each back (display only, never counted as waiting on the owner).
    if (reviewFilesNow.grants.length && data.inbox)
      data.inbox = {
        ...data.inbox,
        decided_for_you: [...reviewFilesNow.grants, ...(data.inbox.decided_for_you ?? [])].sort((a, b) => String(b.at).localeCompare(String(a.at))),
      };
    // UXD-3 (G-5, G-7, G-9): what the Decisions room shows beside the cards (board/decide.js): away mode and the approved
    // asks waiting for Apply, the tasks held back by an uncommitted file or waiting on a cancelled task (the head's
    // warning), the why-now and file grant lines of the questions, and the pulse's auto-merges and auto-defers.
    if (!ctx.demoOn) {
      data.away = awayView(awayNow, AW.readAsks(ctx.FOLDER), queue);
      data.autoDecided = autoRowsNow(queue);
    }
    try {
      data.heldBack = L.uncommittedSkipped(queue, g.uncommitted ?? []);
      data.waitingOnCancelled = L.waitingOnCancelled(queue);
      data.questionLines = questionLinesOf(queue.question);
      data.earlierDecisions = earlierDecisionsOf(queue);
    } catch (e) {
      console.error(`the Decisions lines failed: ${e?.message ?? e}`);
    }
    // Each step gets status and rests; a step with only rests shows them in the title and the label (the focus line
    // reads the label, the cards and the panel the title), not as an empty step.
    if (focusEval && Array.isArray(data.focus?.stage))
      data.focus.stage = data.focus.stage.map((t) => {
        const e = focusEval.get(t.stage);
        if (!e) return t;
        const extra = { status: e.status, rests: e.rests, open: e.open };
        if (e.status === 'done-with-rests') {
          const types = new Map();
          for (const r of e.rests) types.set(r.type, (types.get(r.type) ?? 0) + 1);
          const text = [...types].map(([type, n]) => `${n} ${type}`).join(', ');
          const suffix = ` (done, rests: ${text})`;
          return { ...t, ...extra, title: `${t.title}${suffix}`, label: `${t.label ?? t.title}${suffix}` };
        }
        if (e.status === 'done')
          return { ...t, ...extra, title: `${t.title} (done)`, label: `${t.label ?? t.title} (done)` };
        return { ...t, ...extra };
      });
    // In the data before the version is taken, so the version moves with the issue store.
    data.issuesKey = issuesKey;
    data.advReview = advReview;
    data.routing = routing;
    // Only with types of the user's own: what the task forms offer, and the names on the cards and in the filter.
    if (typesKey !== 'null') data.taskTypes = TT.choices({ cfg: fresh, queue });
    data.securityAudit = securityAudit;
    data.backup = backup;
    data.otherProjects = otherProjects;
    // The "Not building" entries for Decisions (board/decide.js notBuildingPart): drafts first, then decided ones.
    data.notBuilding = notBuilding.list;
    // The other catalog entries grouped by kind (board/decide.js catalogPart, roadmap 0å KD-0); the same cache key.
    data.catalogGroups = notBuilding.groups ?? [];
    // Last: a field put on after this line would change without a new version, and an open board would keep the old one.
    const version = crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex').slice(0, 16);
    quick = {
      seenStamp,
      awayKey,
      autoStamp,
      issuesKey,
      advReviewKey,
      routingKey,
      typesKey,
      securityAuditKey,
      backupKey,
      otherProjectsKey,
      mtime,
      gitKey,
      liveKey,
      clockStep,
      logo,
      mascotFile,
      budget,
      stat: s?.version ?? null,
      listening,
      displayKey,
      captureAnswers,
      doorOn,
      notBuildingKey: notBuilding.key,
      updateKey,
      baseKey,
      version,
      data,
    };
    return quick;
  }

  /**
   * The mission text: the file `mission` points to (in the worktree or the main tree, never outside), otherwise the text itself.
   *
   * "Never outside" is checked the same way as /api/doc (queueBoard.readDocument), not only on the written path:
   *   1. the resolved path must lie under the root (stops `..` and absolute paths),
   *   2. every part under the root is checked with lstat: a symlink or junction (Node reports both as a symlink) is refused,
   *   3. the real path (realpath) must be exactly the real root + the same parts (catches 8.3 short names, other upper and
   *      lower case and links step 2 did not see).
   * Without 2 and 3 a mission path like `docs/link/secret.md`, where `link` is a junction to another folder, would let
   * the board show any file on the machine (red team finding 11, RT-23). A refused path falls back to the text itself.
   */
  function missionFor(o) {
    const s = String(o.mission ?? '');
    // The demo's missions are text; a path in one is never read from the real project.
    if (s && !s.includes('\n') && !ctx.demoOn) {
      // Steps 1-3 and the name rules (no hidden, env or secret names; only .md, .txt, .json) live in the shared rule
      // the CLI uses too (lib/missionPath.js, MISSION-PATH-1).
      const found = MP.resolveMissionPath(s, { roots: [ROOT, MAIN_TREE], dataFolder: ctx.FOLDER });
      if (found?.file) {
        try {
          return { text: fs.readFileSync(found.file, 'utf8').slice(0, 200_000), path: s };
        } catch {
          /* gone between the check and the read */
        }
      }
    }
    return { text: s, path: null };
  }

  return {
    checksReportNow,
    state,
    missionFor,
    /** The state is built again on the next poll (after a write). */
    clearQuick() {
      quick = null;
    },
    /** The Checks tab's report is read again on its next fetch. */
    clearChecksReport() {
      checksReport = { time: 0, report: null };
    },
    /** Every cache of this module back to its start value (demo mode switched the paths behind them). */
    resetState() {
      checksCache = { time: 0, data: null, running: false, key: null };
      parsedQueue = { mtime: null, queue: null };
      markerTry = { time: 0, key: null };
      notBuildingCache = { key: null, list: [] };
      checksReport = { time: 0, report: null };
      changedCache = new Map();
      autoLogCache = { stamp: null, rows: [] };
      quick = null;
    },
  };
}
