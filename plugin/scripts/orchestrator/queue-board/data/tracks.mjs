// =============================================================
// queue-board/data/tracks.mjs: the board's git reads and the agent helpers (server only, never served).
//
// What the state reads about branches and tracks: the git reader (none in demo mode), the branch a task is built on and
// its commits ahead, git status with <remote>/<baseBranch> (once a minute), the base health and the push batch for the
// status line, the commits reverted on the base (the flow figures), and the track badges and Decisions cards: silent,
// spinning, without an agent, waiting on a permission prompt, tool trouble and the review progress "reviews k/n".
//
// Moved out of queue-board.mjs unchanged (SPLIT-1b). tracksData(ctx) builds the functions once; the caches live in its
// closure and resetTracks() puts them back to their start values (demo mode). The live paths (ctx.FOLDER, ctx.TIME_LOG,
// ctx.BASE_HEALTH_FILE) and ctx.demoOn are getters on ctx, read at the moment of the call.
//
// Used by: queue-board.mjs (builds ctx), queue-board/data/state.mjs and statistics.mjs, and queue-board/api/ (branchFor,
// branchInfo, uncommitted, BRANCH_PATTERN, BRANCH_PREFIX).
// Tested in: lib/__tests__/queueBoardState.test.ts, queueBoardServe.test.ts, __tests__/approvalLive.test.ts and the other
// tests that start the board server (__tests__/queueAttempt.test.ts).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const G = require('../../lib/queueGit.js');
const L = require('../../lib/queueLogic.js');
const TK = require('../../lib/timeCost.js');
const ES = require('../../lib/eventStatistics.js');
const BH = require('../../lib/baseHealth.js');
const PB = require('../../lib/pushBatch.js');
const TA = require('../../lib/timeLogArchive.js');
const PE = require('../../lib/prepushEvidence.js');
const KK = require('../../lib/queueConfig.js');

/**
 * UXD-1 G-1: the board's Push: verdict, put together from the same pieces push-check.mjs uses (lib/pushBatch.js
 * blockedTexts with the open merge holds, batchVerdict and nextStep; lib/baseHealth.js ciPushBlockIn; lib/prepushEvidence.js
 * check), so the line says BLOCKED with the reason and the next command `ravenseat push-check` gives. The git facts
 * (batch, external commits, behind, the push proof) come in; the small files (queue.json, ci-health.json, the pre-push
 * record) are read here on every call, so a new CI red, merge hold or pre-push run shows at once.
 * What the board leaves out: push-check's one gh recheck of an open CI red, and the owner's push word (the board reads no
 * transcript), so a CI proof push step is never named, as in push-check before the word.
 * `mergeHold` (G-6) is the queue's merge hold ({ since, until, reason }) while it holds, for the Review header; only then.
 * @returns {{ verdict: string|null, reason?: string, tasks?: number, minTasks?: number, text: string|null, next?: string,
 *   mergeHold?: object }|null} null = no batch and no merge hold
 */
export function pushVerdict({ batch, cfg, folder, queue: given, health = 'unknown', proof = null, external = 0, behind = 0, remote = 'origin', base = 'main', now = Date.now() }) {
  // `queue` (tests) stands in for <folder>/queue.json; the server always reads the file.
  let queue = given ?? null;
  if (given === undefined)
    try {
      queue = JSON.parse(fs.readFileSync(path.join(String(folder), 'queue.json'), 'utf8'));
    } catch {
      queue = null; // error-ignored: no queue, so no merge hold and no held merge
    }
  const hold = L.mergeHoldOf(queue, now);
  const mergeHold = hold ? { mergeHold: { since: hold.since, until: hold.until, reason: hold.reason ?? null } } : {};
  if (!batch) return hold ? { verdict: null, text: null, ...mergeHold } : null;
  const setup = PB.pushSetup(cfg);
  const ciBlock = BH.ciPushBlockIn(folder);
  const prepush = PE.check({ cfg, folder, sha: batch.tip, proof });
  const blocked = [
    ...PB.blockedTexts({ external, behind, from: `${remote}/${base}`, to: base, mode: setup.mode, mergeHolds: PB.openMergeHolds(queue) }),
    ...(ciBlock ? [ciBlock.text] : []),
    ...(prepush.blocked ? [prepush.text] : []),
  ];
  const fullGate = proof?.verdict ?? 'off';
  const deltaBase = proof?.deltaBase ?? null;
  const ciProof = PB.ciProofOn(cfg);
  const verdict = PB.batchVerdict({ batch, setup, health, fullGate, blocked, deltaBase, failing: proof?.failing ?? null, ciProof });
  const next = PB.nextStep({ verdict, batch, setup, health, fullGate, blocked, deltaBase, ciProof, remote, base, now, tip: batch.tip, pushWord: false });
  // The words boardBatch uses ("4 of 10 tasks, NOT YET"), with push-check's reason and next command.
  const counts = setup.minTasks > 0 && setup.mode !== 'per-merge' ? `${batch.taskCount} of ${setup.minTasks}` : `${batch.taskCount}`;
  const text =
    verdict.verdict === 'NOTHING'
      ? 'nothing to push'
      : `${counts} tasks, ${PB.verdictWord(verdict.verdict)}${verdict.verdict === 'BLOCKED' ? ` (${verdict.reason})` : ''}${next ? `. ${next}` : ''}`;
  return {
    verdict: verdict.verdict,
    reason: verdict.reason,
    tasks: batch.taskCount,
    minTasks: setup.minTasks,
    text,
    ...(next ? { next } : {}),
    ...mergeHold,
  };
}

/**
 * BOARD-STATE-POLL-FAST-1: incremental `(start|done)` tail cache for times.jsonl.
 * Avoids re-reading and JSON-parsing megabytes of times.jsonl on every board poll while preserving both `start` and
 * `done` rows (unlike logCache, which only keeps `done` rows). Handles appends incrementally, falls back to a full
 * archive-aware read on truncation/rotation/earlier `from`/file change, and keeps partial trailing lines safe.
 */
export function createAgentTailCache({ readText = TA.readText, fsMod = fs } = {}) {
  let state = { file: null, from: null, size: -1, mtimeMs: -1, ino: null, offset: 0, rev: 0, rows: [] };
  // Keep every row that carries agent_id (start, done, compact, softCheckpoint, contextGuard) so running agents
  // preserve mid-run labelling and activity signals, while skipping guard-* telemetry and >95% of non-agent rows.
  const parseAgentLines = (text, out) => {
    for (const line of String(text ?? '').split(/\r?\n/)) {
      if (!line || (!line.includes('"agent_id"') && !line.includes('"start"') && !line.includes('"done"'))) continue;
      if (/"event"\s*:\s*"guard-/.test(line)) continue;
      try {
        const r = JSON.parse(line);
        if (r && !String(r.event ?? '').startsWith('guard-') && (r.event === 'start' || r.event === 'done' || r.agent_id))
          out.push(r);
      } catch {
        // error-ignored: broken JSONL line skipped
      }
    }
  };
  const trimIncompleteTail = (raw) => {
    const stripped = String(raw ?? '').replace(/\r?\n$/, '');
    const idx = stripped.lastIndexOf('\n');
    return idx >= 0 ? stripped.slice(0, idx + 1) : '';
  };
  const safeStat = (file) => {
    try {
      const s = fsMod.statSync(file);
      return { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino ?? null };
    } catch {
      return null;
    }
  };
  const readExact = (fd, buf, pos, len) => {
    let got = 0;
    while (got < len) {
      const n = fsMod.readSync(fd, buf, got, len - got, pos + got);
      if (n <= 0) break;
      got += n;
    }
    return got;
  };
  /** Exact byte offset of the end of the last complete newline-terminated line in `file` within `maxSize` bytes, or null on I/O error. */
  const lastCompleteOffset = (file, maxSize) => {
    if (!maxSize || maxSize <= 0) return 0;
    let fd = null;
    try {
      fd = fsMod.openSync(file, 'r');
      let end = maxSize;
      while (end > 0) {
        const chunk = Math.min(end, 65_536);
        const startPos = end - chunk;
        const buf = Buffer.allocUnsafe(chunk);
        const got = readExact(fd, buf, startPos, chunk);
        if (got < chunk) return null;
        const idx = buf.subarray(0, got).lastIndexOf(0x0a);
        if (idx >= 0) return startPos + idx + 1;
        end = startPos;
      }
      return 0;
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fsMod.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }
  };
  function read(file, { from = null } = {}) {
    if (!file) return { rows: [], rev: state.rev, mode: 'empty' };
    const st = safeStat(file);
    const sameFile = state.file === file;
    const fromCovered = state.from != null && (from == null ? state.from === -Infinity : from >= state.from);
    if (sameFile && fromCovered && st && st.size === state.size && st.mtimeMs === state.mtimeMs && st.ino === state.ino) {
      return { rows: state.rows, rev: state.rev, mode: 'hit' };
    }
    if (sameFile && fromCovered && st && state.size >= 0 && st.size >= state.size && (state.ino == null || st.ino == null || st.ino === state.ino)) {
      const delta = st.size - state.offset;
      if (delta === 0) {
        state.size = st.size;
        state.mtimeMs = st.mtimeMs;
        return { rows: state.rows, rev: state.rev, mode: 'hit' };
      }
      let fd = null;
      try {
        const buf = Buffer.allocUnsafe(delta);
        fd = fsMod.openSync(file, 'r');
        const n = readExact(fd, buf, state.offset, delta);
        if (n < delta) throw new Error('short-read');
        const slice = buf.subarray(0, n);
        const lastNl = slice.lastIndexOf(0x0a);
        if (lastNl >= 0) {
          const added = [];
          parseAgentLines(slice.subarray(0, lastNl + 1).toString('utf8'), added);
          if (added.length) {
            state.rows.push(...added);
            state.rev++;
          }
          state.offset += lastNl + 1;
        }
        state.size = st.size;
        state.mtimeMs = st.mtimeMs;
        return { rows: state.rows, rev: state.rev, mode: 'append' };
      } catch {
        // Fall through to full rebuild on transient read error or concurrent shrink/short-read
      } finally {
        if (fd !== null) {
          try {
            fsMod.closeSync(fd);
          } catch {
            // ignore close error
          }
        }
      }
    }
    let rows = [];
    let finalSt = st;
    let offset = 0;
    let stable = false;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const pre = attempt === 0 ? st : safeStat(file);
        const parsed = [];
        const text = readText(file, from != null ? { from } : {});
        const post = safeStat(file);
        let off = null;
        if (!post || (pre && pre.size === post.size && pre.mtimeMs === post.mtimeMs && pre.ino === post.ino)) {
          off = post ? lastCompleteOffset(file, post.size) : 0;
        }
        const safeText = post && off !== null && off < post.size ? trimIncompleteTail(text) : text;
        parseAgentLines(safeText, parsed);
        rows = parsed;
        finalSt = post;
        if (off !== null) {
          offset = off;
          stable = true;
          break;
        }
      }
    } catch {
      // missing or unreadable time log
    }
    state = {
      file,
      from: from ?? -Infinity,
      size: stable && finalSt ? finalSt.size : -1,
      mtimeMs: stable && finalSt ? finalSt.mtimeMs : -1,
      ino: stable && finalSt ? finalSt.ino : null,
      offset: stable ? offset : 0,
      rev: state.rev + 1,
      rows,
    };
    return { rows: state.rows, rev: state.rev, mode: 'full' };
  }
  function reset() {
    state = { file: null, from: null, size: -1, mtimeMs: -1, ino: null, offset: 0, rev: state.rev + 1, rows: [] };
  }
  return { read, reset };
}

/** tracksData(ctx): the builders bound to the server's context, with their caches in this closure. */
export function tracksData(ctx) {
  const { CONFIG, MAIN_TREE, BASE, REMOTE, REAL } = ctx;
  const agentTail = createAgentTailCache();
  let mappingCache = { key: null, value: null };
  const agentRowsFor = (tasks) => agentTail.read(ctx.TIME_LOG, { from: TA.activeFrom(tasks) });

  // ---- Git (uncommitted files in the main tree, the branches <branchPrefix><id>) ----------------------------------
  const realGitRead = G.makeGit(REAL.GIT_ROOT);
  // Demo mode has no git: every read answers "nothing" (null), so branches and diffs are empty in the demo.
  const gitRead = (args) => (ctx.demoOn ? null : realGitRead(args));
  const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/;
  const BRANCH_PREFIX = String(CONFIG.branchPrefix ?? 'queue/');
  /** The branch a task is built on: `branch` in the queue, otherwise <branchPrefix><id>. */
  const branchFor = (o) => o.branch ?? `${BRANCH_PREFIX}${o.id}`;

  /** Commits ahead of baseBranch on the branch and the time of the last one (the same question queue.mjs asks). */
  function branchInfo(branch) {
    if (!BRANCH_PATTERN.test(branch)) return { exists: false, commits: 0, lastCommit: null };
    if (gitRead(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) == null)
      return { exists: false, commits: 0, lastCommit: null };
    const commits = Number(String(gitRead(['rev-list', '--count', `${BASE}..${branch}`]) ?? '0').trim());
    const last = commits > 0 ? String(gitRead(['log', '-1', '--format=%cI', branch]) ?? '').trim() : '';
    return { exists: true, commits: commits || 0, lastCommit: last || null };
  }

  // git status in a large repo takes time: read it again at most every minute.
  // At the same time <remote>/<baseBranch> is read, and the paths changed locally since it (for "Suitable for cloud").
  let gitStatus = { time: 0, uncommitted: [], error: false, pushedHead: null, sincePush: [] };
  function uncommitted() {
    if (ctx.demoOn) return gitStatus; // reset to empty when demo mode starts (useDemo), never read from git in the demo
    if (Date.now() - gitStatus.time > 60_000) {
      const u = G.readUncommitted(gitRead);
      const pushedHead =
        String(gitRead(['rev-parse', '-q', '--verify', `refs/remotes/${REMOTE}/${BASE}`]) ?? '').trim() ||
        null;
      const sincePush = pushedHead
        ? String(gitRead(['diff', '--name-only', `refs/remotes/${REMOTE}/${BASE}...${BASE}`]) ?? '')
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      gitStatus = {
        time: Date.now(),
        uncommitted: u ? u.map((x) => x.path) : [],
        error: u == null,
        pushedHead,
        sincePush,
      };
    }
    return gitStatus;
  }

  // ---- SILENT tracks (the badge on the card): the same rule as queue.mjs show (queueLogic.silentTracks), measured with
  // lib/trackActivity.js. The measurement (git, a capped mtime walk per running track) is cached for 60 s per task set, so a
  // refresh of the board does not walk the worktrees again.
  let silentCache = { time: 0, key: null, list: [] };
  /** Tracks marked running with no agent (the Decisions card). Cached like the silent ones, since it asks git. */
  const noAgentCache = { time: 0, list: [] };
  function withoutAgentNow(queue) {
    if (Date.now() - noAgentCache.time < 60_000) return noAgentCache.list;
    let list = [];
    try {
      list = L.noAgentTracks(queue, {
        worktreeBranches: new Set(G.readWorktrees(gitRead).map((w) => w.branch).filter(Boolean)),
        reportOf: (o) => L.findTrackReport(o.id, o.scratchpad ? [o.scratchpad] : []).report,
        rows: () => {
          try {
            return agentRowsFor(queue.tasks).rows;
          } catch {
            return [];
          }
        },
        lastCommitMs: (o) => {
          const s = String(gitRead(['log', '-1', '--format=%ct', `refs/heads/${o.branch}`, '--']) ?? '').trim();
          return /^\d+$/.test(s) ? Number(s) * 1000 : null;
        },
      });
    } catch (e) {
      console.error(`the agent check failed: ${e?.message ?? e}`);
    }
    noAgentCache.time = Date.now();
    noAgentCache.list = list;
    return list;
  }

  // ---- Tracks that wait on a permission prompt (hook-approval-wait.mjs saves the agent; lib/approvalWait.js) ---------
  /**
   * The running tasks whose agent waits on an approval. The agent is mapped to its task by the time log, and when the log
   * has only the agent id (its start row was written before the transcript existed), by the mission at the start of the
   * agent's transcript.
   */
  /**
   * How an agent id is tied to its running task: the time log first, then the mission at the start of the agent's
   * transcript. Null when no task is running or in review. Shared by the approval waits and the tool trouble.
   */
  function agentMapping(queue) {
    const running = (queue.tasks ?? []).filter((o) => o.status === 'running' || o.status === 'review').map((o) => o.id);
    if (!running.length) return null;
    const AW = require('../../lib/approvalWait.js');
    const ACT = require('../../lib/trackActivity.js');
    const tail = agentRowsFor(queue.tasks);
    const cacheKey = `${ctx.TIME_LOG}|${tail.rev}|${running.join(',')}`;
    if (mappingCache.key === cacheKey && mappingCache.value) return mappingCache.value;
    const rows = tail.rows;
    const agentTask = new Map();
    for (const [id, x] of ACT.agentsByTask(rows, running)) for (const a of x.agents) agentTask.set(a, id);
    const endedAt = new Map();
    for (const r of rows) {
      if (r?.event !== 'done' || !r.agent_id) continue;
      const t = Date.parse(r.time ?? '');
      if (Number.isFinite(t) && (endedAt.get(r.agent_id) ?? -Infinity) < t) endedAt.set(r.agent_id, t);
    }
    const root = ACT.transcriptsRoot(MAIN_TREE);
    const taskOf = (agentId) => {
      const p = ACT.findTranscript(root, agentId);
      return p ? AW.missionTask(AW.readHead(p), running, TK) : null;
    };
    const value = { agentTask, taskOf, endedAt, root, ACT };
    mappingCache = { key: cacheKey, value };
    return value;
  }

  /** The running tasks whose agent auto mode refused, or that fails the same tool again and again (lib/toolTrouble.js). */
  function toolTroubleNow(queue) {
    try {
      const TT = require('../../lib/toolTrouble.js');
      const state = TT.read(ctx.FOLDER);
      if (!Object.keys(state).length) return [];
      const m = agentMapping(queue);
      return m ? TT.troubleTasks(state, { agentTask: m.agentTask, taskOf: m.taskOf }) : [];
    } catch (e) {
      console.error(`the tool trouble check failed: ${e?.message ?? e}`);
      return [];
    }
  }

  function approvalNow(queue) {
    try {
      const AW = require('../../lib/approvalWait.js');
      const waits = AW.read(ctx.FOLDER);
      if (!Object.keys(waits).length) return [];
      const m = agentMapping(queue);
      if (!m) return [];
      const { agentTask, taskOf, endedAt, root, ACT } = m;
      return AW.waitingTasks(waits, {
        agentTask,
        taskOf,
        endedAt,
        mtimeOf: (agentId) => {
          const p = ACT.findTranscript(root, agentId);
          try {
            return p ? fs.statSync(p).mtimeMs : null;
          } catch {
            return null;
          }
        },
      });
    } catch (e) {
      console.error(`the approval check failed: ${e?.message ?? e}`);
      return [];
    }
  }

  // ---- The review progress on a card in Review (0l bolk 4) ---------------------------------------------------------
  // The merge gate (lib/reviewItems.js reviewGate) stops a merge while a reviewer receive chose has not reported, or
  // reports H>0. The card shows the same verdict as "reviews k/n" before anyone runs merge. The reviewer transcripts are
  // read only when the agents or the receive change (the key), and only the reviewer types: a track transcript is never
  // opened here. review.requireFindings false: no badge, like no gate.
  let reviewsCache = { fastKey: null, key: null, list: [] };
  /**
   * The rows of a reviewer's transcript the review progress reads (the mission row and the last answer row, as JSONL
   * text: lib/timeCost.js transcriptDigest), streamed in chunks and never held whole (TM-1, lib/clients/claude/transcript.js
   * readLines). Null when it is missing, empty or over 50 MB (the CLI reads up to 300 MB, cli/tracks.mjs readTranscript;
   * the board must not stall on one, so a reviewer with a larger transcript shows as missing here, never as reported).
   * HN-3a (form S): `row` is the agent's time log row; its client's reader reads the file (no `client` field: the legacy
   * source, Claude), and a client without transcripts or entries shows the reviewer as missing, never read as Claude.
   */
  function readSmallTranscript(filePath, row = null) {
    try {
      if (!filePath || fs.statSync(filePath).size > 50 * 1024 * 1024) return null;
      const C = require('../../lib/clients/index.js');
      const tr = C.source(row ?? null)?.transcripts;
      if (typeof tr?.readLines !== 'function') return null;
      const d = TK.transcriptDigest(tr.readLines(filePath), { client: row ?? null });
      return d.lines ? d.text : null;
    } catch {
      return null;
    }
  }
  function reviewsNow(queue) {
    const RI = require('../../lib/reviewItems.js');
    if (!RI.requireOn(CONFIG)) return [];
    const tasks = (queue.tasks ?? []).filter(
      (o) => o.status === 'review' && Array.isArray(o.review_reviewers) && o.review_reviewers.length,
    );
    if (!tasks.length) return [];
    try {
      const ACT = require('../../lib/trackActivity.js');
      let tail = { rows: [], rev: 0 };
      try {
        tail = agentRowsFor(tasks);
      } catch {
        /* no time log: no reviewer has reported */
      }
      const fastKey = JSON.stringify([
        tail.rev,
        tasks.map((o) => [o.id, o.review_at ?? o.t_receive ?? null, o.review_reviewers, o.started ?? o.picked_at ?? o.added_at ?? null]),
      ]);
      if (reviewsCache.fastKey === fastKey) return reviewsCache.list;
      const rows = tail.rows;
      const per = tasks.map((o) => {
        const { secure, uncertainOnes } = L.agentsForTask(rows, o.id, { from: o.started ?? o.picked_at ?? o.added_at ?? null });
        const agents = [...secure, ...uncertainOnes.map((x) => ({ ...x, uncertain: true }))].filter(
          (x) => L.REVIEWER_TYPES.includes(x.type) || o.review_reviewers.includes(x.type),
        );
        return { o, agents };
      });
      const key = JSON.stringify(
        per.map(({ o, agents }) => [o.id, o.review_at ?? o.t_receive ?? null, o.review_reviewers, agents.map((x) => [x.agent, x.row?.time])]),
      );
      if (reviewsCache.key === key) {
        reviewsCache.fastKey = fastKey;
        return reviewsCache.list;
      }
      const root = ACT.transcriptsRoot(MAIN_TREE);
      const list = [];
      for (const { o, agents } of per) {
        const read = [];
        for (const x of agents) {
          const text = readSmallTranscript(ACT.findTranscript(root, x.agent), x.row ?? null);
          if (!text || (x.uncertain && !L.missionNamesTask(text, o.id))) continue;
          read.push({ ...x, text });
        }
        const p = RI.progress({
          ...RI.gateOf(o),
          reports: RI.reportsOf(read, o.review_reviewers, L),
        });
        if (p) list.push({ id: o.id, ...p });
      }
      reviewsCache = { fastKey, key, list };
      return list;
    } catch (e) {
      console.error(`the review progress failed: ${e?.message ?? e}`);
      return [];
    }
  }

  function silentNow(queue) {
    const limitMin = L.silentMinFor(queue);
    const running = (queue.tasks ?? []).filter((o) => L.silentWatched(o));
    const key = `${limitMin}|${running.map((o) => `${o.id}:${o.started ?? ''}:${o.attempts?.at(-1)?.reserved ?? ''}`).join(',')}`;
    if (silentCache.key === key && Date.now() - silentCache.time < 60_000) return silentCache.list;
    let list = [];
    try {
      if (limitMin > 0 && running.length) {
        const ACT = require('../../lib/trackActivity.js');
        const worktrees = G.readWorktrees(gitRead).filter((w) => w.branch);
        const worktreeBranches = new Set(worktrees.map((w) => w.branch));
        const candidates = L.silentCandidates(queue, worktreeBranches);
        if (candidates.length) {
          const now = Date.now();
          let rows = [];
          try {
            rows = agentRowsFor(candidates).rows;
          } catch {
            /* no time log: the other sources still count */
          }
          const agents = ACT.agentsByTask(
            rows,
            candidates.map((o) => o.id),
          );
          const root = ACT.transcriptsRoot(MAIN_TREE);
          const lastActivity = {};
          for (const o of candidates)
            lastActivity[o.id] = ACT.lastActivity({
              branch: o.branch,
              worktree: worktrees.find((w) => w.branch === o.branch)?.path ?? null,
              trackDirs: o.scratchpad ? [path.join(o.scratchpad, o.id)] : [],
              agents: agents.get(o.id) ?? null,
              findTranscript: (agentId) => ACT.findTranscript(root, agentId),
              git: gitRead,
              freshMs: now - limitMin * 60_000,
            }).ms;
          list = L.silentTracks(queue, {
            worktreeBranches,
            lastActivity,
            hasReport: (o) => L.reportSinceStart(o, L.findTrackReport(o.id, o.scratchpad ? [o.scratchpad] : []).report),
            now,
            limitMin,
          });
        }
      }
    } catch (e) {
      console.error(`the silence check failed: ${e?.message ?? e}`);
    }
    silentCache = { time: Date.now(), key, list };
    return list;
  }

  // ---- SPINNING tracks (the Decisions card after an hour): the same rule as ravenseat show (lib/trackSpin.js), cached 60 s.
  let spinCache = { time: 0, key: null, list: [] };
  function spinningNow(queue, silent) {
    const SP = require('../../lib/trackSpin.js');
    const limitMin = SP.spinMinFor(queue);
    const running = (queue.tasks ?? []).filter((o) => L.silentWatched(o));
    const key = `${limitMin}|${running.map((o) => `${o.id}:${o.started ?? ''}`).join(',')}|${(silent ?? []).map((x) => x.id).join(',')}`;
    if (spinCache.key === key && Date.now() - spinCache.time < 60_000) return spinCache.list;
    let list = [];
    try {
      const worktreeBranches = new Set(G.readWorktrees(gitRead).map((w) => w.branch).filter(Boolean));
      const candidates = limitMin > 0 ? L.silentCandidates(queue, worktreeBranches) : [];
      if (candidates.length) {
        const ACT = require('../../lib/trackActivity.js');
        let rows = [];
        try {
          rows = agentRowsFor(candidates).rows;
        } catch {
          /* no time log: no agents to measure */
        }
        const agents = ACT.agentsByTask(rows, candidates.map((o) => o.id));
        const root = ACT.transcriptsRoot(MAIN_TREE);
        const skip = new Set((silent ?? []).map((x) => x.id));
        const measures = {};
        const lastCommit = {};
        for (const o of candidates) {
          if (skip.has(o.id) || L.reportSinceStart(o, L.findTrackReport(o.id, o.scratchpad ? [o.scratchpad] : []).report)) continue;
          const newest = [...(agents.get(o.id)?.agents ?? [])]
            .map((id) => ACT.findTranscript(root, id))
            .filter(Boolean)
            .map((p) => ({ p, ms: fs.statSync(p).mtimeMs }))
            .sort((p, q) => q.ms - p.ms)[0];
          // HN-3a: the transcript is read with the client of the track's newest attempt (SP.attemptClient).
          const m = newest ? SP.measure(newest.p, { attempt: SP.attemptClient(o) }) : null;
          if (!m) continue;
          measures[o.id] = m;
          const s = String(gitRead(['log', '-1', '--format=%ct', `refs/heads/${o.branch}`, '--']) ?? '').trim();
          lastCommit[o.id] = /^\d+$/.test(s) ? Number(s) * 1000 : null;
        }
        list = SP.spinningTracks(queue, { candidates, measures, lastCommit, skip, limitMin });
      }
    } catch (e) {
      console.error(`the spinning check failed: ${e?.message ?? e}`);
    }
    spinCache = { time: Date.now(), key, list };
    return list;
  }

  // ---- The base health (the base gate's verdict for the current base tip) ------------------------------------------
  const BASE_SETUP = BH.baseGateSetup(CONFIG);
  let baseTipCache = { time: 0, tip: null };
  /** { status, tip, fixTask, text } or null when the base gate is off. The tip is read at most once a minute. */
  function baseHealthNow() {
    if (!BASE_SETUP.enabled) return null;
    try {
      if (Date.now() - baseTipCache.time > 60_000)
        baseTipCache = { time: Date.now(), tip: String(gitRead(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]) ?? '').trim() || null };
      return BH.boardHealth({ state: BH.readState(ctx.BASE_HEALTH_FILE), tip: baseTipCache.tip, setup: BASE_SETUP, branch: BASE });
    } catch {
      return null;
    }
  }

  // ---- The push batch (merged tasks not on <remote>/<baseBranch>, lib/pushBatch.js) ------------------------------------
  let pushBatchCache = { time: 0, batch: null, external: 0, behind: 0, proof: null };
  let verdictCache = { key: null, value: null };
  /** The git facts push-check stops on besides the base: external commits, a remote ahead of us, the proof on the tip. */
  function pushFacts(from, to, batch, cfg) {
    if (!batch) return { external: 0, behind: 0, proof: null };
    const raw = G.readFirstParents(gitRead, { from, to }) ?? [];
    const plan = L.pushPlan(G.classify(gitRead, raw, { from }).reverse());
    const behind = Number(String(gitRead(['rev-list', '--count', `${to}..${from}`]) ?? '0').trim()) || 0;
    // dp1 r1 #10: the push proof push-check reads (a full run on the tip, or a delta proof), so the board agrees.
    const proof = require('../../lib/gateEvidence.js').pushProof({ folder: ctx.FOLDER, sha: batch.tip, cfg, git: gitRead });
    return { external: plan.externalOnes.length, behind, proof };
  }
  /**
   * The Push: line (pushVerdict) or null (no remote ref yet and no merge hold, or git failed). git is read at most once a
   * minute; the config (UXD-1: fresh, as push-check reads it), the base health of the tip, the CI red, the merge holds
   * and the pre-push record on every call.
   */
  function pushBatchNow() {
    try {
      const cfg = KK.config({ fresh: true });
      if (Date.now() - pushBatchCache.time > 60_000) {
        const from = `refs/remotes/${REMOTE}/${BASE}`;
        const to = `refs/heads/${BASE}`;
        const batch = PB.readBatch(gitRead, { from, to, prefix: BRANCH_PREFIX, withCommits: false });
        pushBatchCache = { time: Date.now(), batch, ...pushFacts(from, to, batch, cfg) };
      }
      const { batch, external, behind, proof } = pushBatchCache;
      // The state is asked for on every poll: the files are only read again when one of them, the push setup, the git
      // facts or the minute (a merge hold ends by itself) changed.
      const folder = ctx.FOLDER;
      const stamp = (f) => {
        try {
          return fs.statSync(path.join(folder, f)).mtimeMs;
        } catch {
          return 0; // error-ignored: a missing file has no time
        }
      };
      const key = JSON.stringify([folder, pushBatchCache.time, cfg.push ?? null, Math.floor(Date.now() / 60_000), ...['queue.json', BH.CI_FILE, PE.FILE, 'base-health.json'].map(stamp)]);
      if (verdictCache.key === key) return verdictCache.value;
      // The health as push-check reads it: base-health.json's verdict for exactly the tip (red blocks).
      const health = batch?.tip ? BH.verdict(BH.readState(path.join(folder, 'base-health.json')), batch.tip) : 'unknown';
      const value = pushVerdict({ batch, cfg, folder, health, proof, external, behind, remote: REMOTE, base: BASE });
      verdictCache = { key, value };
      return value;
    } catch {
      return null;
    }
  }

  let revertedCache = { time: 0, commits: new Set() };
  /** The commits reverted on the base. Read at most once a minute, like the base tip. */
  function revertedNow() {
    if (Date.now() - revertedCache.time > 60_000)
      revertedCache = {
        time: Date.now(),
        commits: ES.revertedCommitsIn(gitRead(['log', BASE, '--grep=This reverts commit', '--format=%B'])),
      };
    return revertedCache.commits;
  }

  return {
    BRANCH_PATTERN,
    BRANCH_PREFIX,
    branchFor,
    branchInfo,
    uncommitted,
    withoutAgentNow,
    toolTroubleNow,
    approvalNow,
    reviewsNow,
    silentNow,
    spinningNow,
    baseHealthNow,
    pushBatchNow,
    revertedNow,
    /** Every cache of this module back to its start value (demo mode switched the paths behind them). */
    resetTracks() {
      // noAgentCache is not reset, as before the split.
      agentTail.reset();
      mappingCache = { key: null, value: null };
      gitStatus = { time: 0, uncommitted: [], error: false, pushedHead: null, sincePush: [] };
      silentCache = { time: 0, key: null, list: [] };
      reviewsCache = { key: null, list: [] };
      spinCache = { time: 0, key: null, list: [] };
      baseTipCache = { time: 0, tip: null };
      pushBatchCache = { time: 0, batch: null, external: 0, behind: 0, proof: null };
      verdictCache = { key: null, value: null };
      revertedCache = { time: 0, commits: new Set() };
    },
  };
}
