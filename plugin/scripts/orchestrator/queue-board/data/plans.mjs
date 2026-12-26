// =============================================================
// queue-board/data/plans.mjs: the plan register as the Plans room reads it (server only, never served).
//
// plans() is the data of GET /api/plans (queuePlanView.plansData on plans.json and the queue with its archive, the lead
// and decision section read from the plan documents), rebuilt when one of the files, a live marker or the 10-minute clock
// step changes (AUD-B4-4). waitOnPlans is the
// live update (?wait=1, fs.watch on the data folder), and planSearch the full-text search of /api/plan-search.
//
// Moved out of queue-board.mjs unchanged (SPLIT-1b). plansData(ctx) builds the functions once; the caches live in its
// closure. planCache and planSearch are getters (always the current one); remakePlanReaders() makes the document
// readers again on the live source root (demo mode), and resetPlans() drops the cache, closes the watcher and answers
// the waiting calls.
//
// Used by: queue-board.mjs (builds ctx, demo mode) and queue-board/api/ (plans.mjs, planEdits.mjs).
// Tested in: lib/__tests__/queuePlanView.test.ts, queuePlanRead.test.ts, queuePlanWork.test.ts and the other tests that
// start the board server.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const T = require('../../lib/queueBoard.js');
const L = require('../../lib/queueLogic.js');
const S = require('../../lib/queueStatistics.js');
const P = require('../../lib/queuePlan.js');
const PRIVACY = require('../../lib/queuePlanView.js');
const KK = require('../../lib/queueConfig.js');
const QARCH = require('../../lib/queueArchive.js');

/** No file: the stamp of a missing or unreadable file. */
export const NO_STAMP = '0';

/**
 * A file's stamp for a cache key: its time and size (`<mtimeMs>:<size>`, so a rewrite in the same millisecond still
 * changes it), NO_STAMP when it is missing or cannot be read. Never throws. Shared with data/state.mjs (cicd-RV76).
 */
export function stampOf(f) {
  try {
    const st = fs.statSync(f);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return NO_STAMP;
  }
}

/** plansData(ctx): the builders bound to the server's context, with their caches in this closure. */
export function plansData(ctx) {
  const { FEATURES } = ctx;

  // ---- The plan register: read only, rebuilt when plans.json or queue.json changes, when a "Working now" marker
  // expires, and every 10 minutes for what only the calendar moves (stale, deadlines). Writing to the register never goes via the board in this track.
  let planCache = null;
  // The lead of a plan without a summary, read from its plan document (P3 of plans/plans-tab-ux-review-2026-11-19.md;
  // queueBoard.planLeadReader: the /api/doc guard, cached per file by time and size). One reader for the process, so the
  // cache lives as long as the board.
  // `let`: demo mode makes both again on the demo folder's documents (useDemo), and back.
  let planLead = T.planLeadReader(ctx.SOURCE_ROOT, { fs, path });
  // P5: the full-text search in the plan documents (queueBoard.planDocSearcher: the same source, guard and cap as the
  // lead, passages cached per file by time and size). One searcher for the process, like the lead reader.
  let planSearch = T.planDocSearcher(ctx.SOURCE_ROOT, { fs, path });
  // PG-1/PG-3: the decision section's state for a large plan's detail panel (queueBoard.planDecisionReader: the same
  // guard, cached per file by time and size). The zones are read again with each new plans() answer, and the catalog
  // and its record are in the key, so an accepted zone shows on the next poll; the Plans room off reads nothing (the
  // caller passes no reader). AUD-B4-4: one reader for the process (remade with the source root), so its per-file cache
  // outlives a rebuild; the zones it asks go through `zonesNow`, set before each build.
  let zonesNow = null;
  const zonesProxy = Object.assign((...args) => (zonesNow && !zonesNow.empty ? zonesNow(...args) : []), {
    get empty() {
      return typeof zonesNow !== 'function' || zonesNow.empty === true;
    },
  });
  const makeDecisionReader = () => T.planDecisionReader(ctx.SOURCE_ROOT, { fs, path }, { zonesFor: zonesProxy });
  let planDecision = makeDecisionReader();
  const planDecisionFor = () => {
    zonesNow = null;
    try {
      // The demo has no catalog: the real project's zones are never read for it.
      if (!ctx.demoOn) zonesNow = require('../../lib/catalogZones.js').zonesOnDisk();
    } catch {
      // error-ignored: a zone only raises attention; the size rule still applies
    }
    return planDecision;
  };
  /**
   * AUD-B4-4: the register parsed on its file time and size, so a poll can ask which "Working now" markers are live
   * (they expire with the clock, never with a write) without a rebuild.
   */
  let parsedReg = { stamp: null, reg: null };
  function regOn(stamp) {
    if (parsedReg.stamp === stamp && parsedReg.reg) return parsedReg.reg;
    const reg = fs.existsSync(ctx.PLAN_FILE) ? P.normalize(JSON.parse(fs.readFileSync(ctx.PLAN_FILE, 'utf8'))) : P.emptyRegister();
    parsedReg = { stamp, reg };
    return reg;
  }
  /** The owner's catalog record (an accepted zone lands there): its time and size, or '-' when no zone is read. */
  function zonesStamp() {
    if (ctx.demoOn || !FEATURES.plans) return '-';
    try {
      return stampOf(path.join(ctx.FOLDER, require('../../lib/catalog.js').LEDGER_FILE));
    } catch {
      return '-';
    }
  }
  /** AUD-B4-4: how often the register view is built again with nothing changed, for the parts only the clock moves. */
  const CLOCK_STEP_MS = 600_000;
  function plans() {
    const mt = (f) => {
      try {
        return fs.statSync(f).mtimeMs;
      } catch {
        return 0;
      }
    };
    // The Roadmap settings (plans.* in queue.config.json) are read fresh and are part of the key, so a change in the gear
    // reaches the open board on its next poll without a restart.
    const view = KK.plansView(KK.config({ fresh: true }));
    // AUD-B4-4: no minute in the key (an idle board parsed the queue, the archive and the register every minute). The
    // live markers stand in for "Working now", the record's stamp for an accepted zone, and a 10-minute step for what
    // only the calendar moves (deadlines, stale, the capacity window).
    const planStamp = stampOf(ctx.PLAN_FILE);
    let working = '';
    try {
      working = Object.keys(P.activeEntries(regOn(planStamp))).sort().join(',');
    } catch {
      // error-ignored: an unreadable register is read and reported by the build below
    }
    // ctx.now: a test's clock; the server passes none.
    const clockStep = Math.floor((ctx.now?.() ?? Date.now()) / CLOCK_STEP_MS);
    const key = `${planStamp}|${mt(ctx.FILE)}|${QARCH.cacheStamp(ctx.FOLDER)}|${working}|${zonesStamp()}|${clockStep}|${JSON.stringify(view)}`;
    if (planCache?.key === key) return planCache;
    const reg = fs.existsSync(ctx.PLAN_FILE)
      ? P.normalize(JSON.parse(fs.readFileSync(ctx.PLAN_FILE, 'utf8')))
      : P.emptyRegister();
    // With the archived tasks: a plan's status is derived from its linked tasks, so archiving one never changes it.
    const queue = fs.existsSync(ctx.FILE) ? QARCH.withArchive(JSON.parse(fs.readFileSync(ctx.FILE, 'utf8')), ctx.FOLDER) : {};
    const now = new Date();
    const fk = L.rankingContext(queue, now.getTime());
    // The column and focus stage for a queue task (same rules as the cards on the board, queueBoard.board).
    const queueInfo = (o) => {
      const column = o.id ? T.columnFor(o) : null;
      if (column !== 'queue') return { column, applies: fk.applies };
      const p = L.focusSpace(o, fk);
      const stage = p.step != null ? queue.focus?.order?.[p.step] : null;
      return {
        column,
        applies: fk.applies,
        step: p.step,
        outside: fk.applies ? p.outside : false,
        step_title: stage ? L.stepTitle(stage, queue) : null,
      };
    };
    // The pace for the capacity figure on the overview (finished queue tasks per week, as `plan check`).
    const window = P.CAPACITY_WINDOW_DAYS ?? 28;
    const donePerWeek =
      S.doneInWindow(queue, S.daysBackward(now.getTime(), window)).length / (window / 7);
    const data = {
      ...PRIVACY.plansData(reg, queue, {
        now,
        queueInfo,
        queuePlan: P,
        donePerWeek,
        // No document is read while the Plans room is off.
        leadFor: FEATURES.plans ? planLead : null,
        decisionFor: FEATURES.plans ? planDecisionFor() : null,
      }),
      exists: fs.existsSync(ctx.PLAN_FILE),
      view,
    };
    const version = crypto.createHash('sha1').update(JSON.stringify(data)).digest('hex').slice(0, 16);
    planCache = { key, version, data };
    return planCache;
  }

  // ---- Live update. GET /api/plans?version=…&wait=1 waits (at most WAIT_MS) until plans.json
  // or queue.json changes, so changes from a Claude Code session show without reloading the page. The folder is watched with
  // fs.watch (the files are written atomically with rename); if that does not work, the call answers "unchanged" after the wait, and the client
  // asks again. Read only.
  const WAIT_MS = 25_000;
  const PLAN_WAITERS = new Set();
  let planGuard = null;
  function planGuardOn() {
    if (planGuard !== null) return;
    try {
      let time = null;
      planGuard = fs.watch(ctx.FOLDER, (_event, name) => {
        if (name && !/^(plans|queue)\.json$/.test(String(name))) return;
        clearTimeout(time);
        // A short pause: a write is a tmp file + rename, and queue.mjs can write both files one after the other.
        time = setTimeout(() => {
          for (const v of [...PLAN_WAITERS]) v();
        }, 150);
      });
      planGuard.on('error', () => {
        planGuard?.close();
        planGuard = false;
      });
    } catch {
      planGuard = false; // fs.watch does not work here: the calls answer after the wait
    }
  }
  /**
   * Waits until the register changes, the client leaves, or WAIT_MS has passed. `res` (not req): req sends "close" as soon as a
   * GET without a body is fully read, res only when the connection closes.
   */
  function waitOnPlans(res) {
    planGuardOn();
    return new Promise((done) => {
      let time = null;
      const v = () => {
        PLAN_WAITERS.delete(v);
        clearTimeout(time);
        res.off('close', v);
        done();
      };
      time = setTimeout(v, WAIT_MS);
      PLAN_WAITERS.add(v);
      res.on('close', v);
    });
  }

  return {
    plans,
    waitOnPlans,
    get planCache() {
      return planCache;
    },
    get planSearch() {
      return planSearch;
    },
    /** The lead reader and the searcher again, on the live source root (demo mode switched it). */
    remakePlanReaders() {
      planLead = T.planLeadReader(ctx.SOURCE_ROOT, { fs, path });
      planSearch = T.planDocSearcher(ctx.SOURCE_ROOT, { fs, path });
      planDecision = makeDecisionReader();
    },
    /** The cache back to its start value, and the live update off the old data folder. */
    resetPlans() {
      planCache = null;
      parsedReg = { stamp: null, reg: null };
      // The live update watched the old data folder: close it (the next wait watches the new one) and answer the waiters.
      if (planGuard) {
        try {
          planGuard.close();
        } catch {
          // error-ignored: a watcher that is already gone needs no closing
        }
      }
      planGuard = null;
      for (const v of [...PLAN_WAITERS]) v();
    },
  };
}
