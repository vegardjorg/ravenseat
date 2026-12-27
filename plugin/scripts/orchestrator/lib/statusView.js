// =============================================================
// statusView.js: what runs, where it waits and why, for `ravenseat status --gates|--runs|--agents|--all` (cli/status.mjs)
// and, from the same object, the board later (TOKEN-6).
//
// Why: the orchestrator ran 116 tail/grep calls on Claude Code's task-output files (~100k characters) to learn which
// gates run, targeted or full, who holds the gate queue and why a task waits (token review 13.12, section 7). Every
// one of those facts is already in the queue's own data: the machine queue's slots and lines (lib/gateQueueView.js
// snapshot, per lane of lib/gateQueue.js laneRoots), the evidence lock (lib/gateEvidence.js lockRoot), the wait-mode runs
// (lib/waitMode.js, read by lib/pulseRuns.js runList) and the active tasks in queue.json. This module only shapes them.
//
// Test level: per gate run the PLANNED level (what the run asked for: its kind, or a targeted `ravenseat heavy` vitest run)
// and the ACTUALLY RUNNING level (the command the holder notes in its slot's progress.json: a vitest run with N test
// files is targeted, test-phases or a bare vitest run is the full suite). Without such a note it says unknown, never a
// guess.
//
// Pure: data in, an object or lines out. The reads are in lib/pulseRuns.js (runList, gateLanes) and cli/status.mjs.
// Tested in tests/orchestrator/lib/__tests__/statusView.test.ts.
// =============================================================
'use strict';

/** A test file as a vitest run names it (with a name before `.test`, as lib/gateQueue.js isTargetedRun reads it). */
const TEST_FILE = /(^|[\\/])[^\\/.][^\\/]*\.(test|spec)\.[cm]?[jt]sx?$/i;
const VITEST_RUN = /(^|[\\/\s])vitest(\.[cm]?js)?\s+run\b/i;
const FULL_SUITE = /test-phases\.mjs|(^|\s)npm\s+(run\s+)?test(\s|$)/i;
/** How much of a running command a line shows. */
const COMMAND_CHARS = 60;

const cut = (s, n = COMMAND_CHARS) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** Seconds as mm:ss, or h:mm:ss from an hour; '?' when unknown. */
function clock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '?';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

/** The test files a command names, or 0. */
function testFiles(command) {
  const words = String(command ?? '')
    .split(/\s+/)
    .map((w) => w.replace(/^["']|["']$/g, ''))
    .filter(Boolean);
  return words.filter((w) => TEST_FILE.test(w)).length;
}

/**
 * The level a command runs: { level: 'targeted'|'full suite'|'other'|'unknown', files: number|null }. A vitest run that
 * names test files is targeted with that count; test-phases, `npm test` or a vitest run with no file is the full suite;
 * any other command is a step that runs no tests (lint, a build); no command is unknown. Pure.
 */
function levelOf(command) {
  if (command == null || String(command).trim() === '') return { level: 'unknown', files: null };
  const text = String(command);
  const files = testFiles(text);
  if (VITEST_RUN.test(text) && files > 0) return { level: 'targeted', files };
  if (FULL_SUITE.test(text) || VITEST_RUN.test(text)) return { level: 'full suite', files: null };
  if (/test-changed\.mjs/i.test(text)) return { level: 'changed tests (picking)', files: null };
  return { level: 'other', files: null };
}

/** What a run asked for: its kind, a `ravenseat heavy` command as targeted or heavy by its own words. Pure. */
function plannedOf(x) {
  const kind = String(x?.kind ?? '?').replace(/\s*\(.*\)$/, '');
  if (kind === 'heavy') {
    const l = levelOf(x?.command);
    return l.level === 'targeted' ? 'targeted' : l.level === 'full suite' ? 'full suite' : 'heavy';
  }
  return kind;
}

/**
 * One gate row: { lane, state: 'running'|'queued', track, project, pid, kind, planned, actual, files, elapsedSec, slot,
 * position, merge, stuck, command }. `files` is the count the running command (or a heavy command) names, null unknown.
 */
function gateRow(lane, x, state) {
  const planned = plannedOf(x);
  // The actual level: the holder's noted command; a heavy run's own command is what it runs.
  const actualCmd = state === 'running' ? (x.running ?? (x.kind === 'heavy' ? x.command : null)) : null;
  const actual = state === 'running' ? levelOf(actualCmd) : { level: 'not started', files: null };
  const plannedFiles = x.kind === 'heavy' ? testFiles(x.command) || null : null;
  return {
    lane,
    state,
    track: x.track ?? null,
    project: x.project ?? null,
    pid: x.pid ?? null,
    kind: x.kind ?? null,
    planned,
    actual: actual.level,
    files: actual.files ?? plannedFiles,
    elapsedSec: state === 'running' ? (x.ageSec ?? (Number.isFinite(x.ageMin) ? x.ageMin * 60 : null)) : (x.waitSec ?? (Number.isFinite(x.waitMin) ? x.waitMin * 60 : null)),
    slot: state === 'running' ? (x.slot ?? null) : null,
    position: state === 'queued' ? (x.position ?? null) : null,
    merge: x.merge === true,
    stuck: x.stuck ?? null,
    command: actualCmd ? cut(actualCmd) : null,
  };
}

/** A note when the running level is not the planned one (a targeted run that runs the full suite), else null. */
function levelNote(r) {
  if (r.state !== 'running') return null;
  if (r.actual === 'unknown') return 'running level unknown (no progress note in the slot yet)';
  if (r.planned === 'targeted' && r.actual === 'full suite') return 'planned targeted, but it runs the full suite';
  if (r.planned === 'quick' && r.actual === 'full suite') return 'a quick gate that runs the full suite';
  return null;
}

/**
 * The gate part: { enabled, running, queued, rows, slots: [{ lane, held, slots }], fullSuite: rows, lock }. `lanes` is
 * lib/pulseRuns.js gateLanes().lanes. Running rows first (by lane, then slot), then the queued ones (by lane, then
 * position). Pure.
 */
function gatesView(gl) {
  const lanes = gl?.lanes ?? [];
  const running = [];
  const queued = [];
  for (const l of lanes) {
    for (const h of l.holders ?? []) running.push(gateRow(l.name, h, 'running'));
    for (const w of l.waiters ?? []) queued.push(gateRow(l.name, w, 'queued'));
  }
  const lockH = (gl?.lock?.holders ?? [])[0] ?? null;
  const lock = gl?.lock
    ? {
        holder: lockH ? { track: lockH.track ?? null, kind: lockH.kind ?? null, pid: lockH.pid ?? null, merge: lockH.merge === true, elapsedSec: lockH.ageSec ?? null } : null,
        waiters: (gl.lock.waiters ?? []).map((w) => ({ track: w.track ?? null, kind: w.kind ?? null, pid: w.pid ?? null, position: w.position, merge: w.merge === true, waitSec: w.waitSec ?? null })),
      }
    : null;
  return {
    enabled: gl?.enabled === true,
    running: running.length,
    queued: queued.length,
    rows: [...running, ...queued].map((r) => ({ ...r, note: levelNote(r) })),
    slots: lanes.map((l) => ({ lane: l.name, held: (l.holders ?? []).length, slots: l.slots })),
    fullSuite: running.filter((r) => r.planned === 'full' || r.actual === 'full suite'),
    lock,
  };
}

const who = (r) => r.track ?? `${r.project ?? '?'} pid ${r.pid ?? '?'}`;

/**
 * The file column of a gate row (cicd-RV14, review of TOKEN-6, L2): the count the command names; `all files` for a full
 * run (kind full, or a command that runs the full suite), whose count is the whole suite; `no tests` for a step that
 * runs none (lint, a build); `? files` only when nothing says it yet: a quick gate picks its files (test-changed) once
 * it runs, and a run with no progress note has not said what it runs. Pure.
 */
function filesText(r) {
  if (r.files != null) return `${r.files} file${r.files === 1 ? '' : 's'}`;
  if (r.planned === 'full' || r.planned === 'full suite' || r.actual === 'full suite') return 'all files';
  if (r.actual === 'other') return 'no tests';
  return '? files';
}

/** The gate part as lines (the GATES header, one line per run, the full suite, the slots, the evidence lock). Pure. */
function gatesText(v) {
  if (!v.enabled) return ['GATES the machine gate queue is off (gateQueue.enabled), so there is no slot or line to show.'];
  const out = [`GATES ${v.running} running, ${v.queued} waiting`];
  const width = Math.max(12, ...v.rows.map((r) => who(r).length + 2));
  for (const r of v.rows) {
    const lane = r.lane === 'gate' ? '' : ` [${r.lane} lane]`;
    const files = filesText(r);
    if (r.state === 'running') {
      const level = `planned ${r.planned}, running ${r.actual}`;
      out.push(
        `${who(r).padEnd(width)}${(r.merge ? `merge ${r.kind ?? '?'}` : (r.kind ?? '?')).padEnd(12)}${files.padStart(9)}  ${clock(r.elapsedSec)}  slot ${r.slot ?? '?'}${lane}  ${level}` +
          `${r.command ? ` (\`${r.command}\`)` : ''}${r.note ? `; ${r.note}` : ''}${r.stuck ? `; ${r.stuck}` : ''}`,
      );
    } else {
      out.push(`${who(r).padEnd(width)}${'QUEUED'.padEnd(12)}${files.padStart(9)}  ${clock(r.elapsedSec)}  position ${r.position ?? '?'}${lane}  planned ${r.planned}`);
    }
  }
  out.push(`Full suite: ${v.fullSuite.length ? v.fullSuite.map((r) => `${who(r)} (${r.kind ?? '?'}, ${clock(r.elapsedSec)})`).join('; ') : 'none'}`);
  out.push(`Machine slots: ${v.slots.map((s) => `${s.lane === 'gate' ? 'gate' : `${s.lane} lane`} ${s.held}/${s.slots}`).join(', ')}`);
  if (v.lock && (v.lock.holder || v.lock.waiters.length)) {
    const h = v.lock.holder;
    const held = h ? `held by ${h.merge ? 'merge ' : ''}${h.kind ?? '?'} of ${h.track ?? '?'} (pid ${h.pid ?? '?'}, ${clock(h.elapsedSec)})` : 'free';
    const line = v.lock.waiters.map((w) => `${w.position}. ${w.track ?? '?'} ${w.kind ?? '?'} ${clock(w.waitSec)}`).join('; ');
    out.push(`Evidence lock: ${held}; ${v.lock.waiters.length} waiting${line ? ` (${line})` : ''}`);
  } else out.push('Evidence lock: free, nobody waiting');
  return out;
}

/**
 * The runs part: the wait-mode runs (lib/pulseRuns.js runList), each with its next command. `all`: every run in the
 * folder; otherwise the running ones and the finished or lost ones whose output is unread. Newest first. Pure.
 */
function runsView(list, { all = false, cli = 'ravenseat' } = {}) {
  const rows = (list ?? [])
    .filter((r) => all || r.state === 'running' || r.unread)
    .sort((x, y) => String(y.startedAt ?? '').localeCompare(String(x.startedAt ?? '')))
    .map((r) => ({ ...r, next: `${cli} ${r.command} --wait ${r.id}` }));
  return { running: rows.filter((r) => r.state === 'running').length, rows, hidden: (list ?? []).length - rows.length };
}

function runState(r) {
  if (r.state === 'running') return 'running';
  if (r.state === 'lost') return 'ended without a result';
  return `finished exit ${r.exit ?? '?'}${r.timedOut ? ', timed out' : ''}${r.unread ? ', output unread' : ''}`;
}

/** The runs part as lines. Pure. */
function runsText(v) {
  const out = [`RUNS ${v.running} running, ${v.rows.length - v.running} finished to read`];
  for (const r of v.rows) out.push(`${r.id}  ${r.command}${r.track ? ` ${r.track}` : ''}  ${runState(r)}  ${clock(r.ageSec)}  Next: ${r.next}`);
  if (v.hidden > 0) out.push(`(${v.hidden} finished run${v.hidden === 1 ? '' : 's'} already read; --all shows them)`);
  return out;
}

const ACTIVE = ['running', 'picked', 'review'];

/**
 * The agents part: each active task (running, picked, review) with where it is now: its gate slot, its place in a lane's
 * line or the evidence lock's line, its wait-mode run, or none of those. `gates` is gatesView(), `runs` runsView(). Pure.
 * CDX-STATUS-1, from cli/status.mjs agentFacts: `delivered` (findDeliveries: the row says so, with the receive command),
 * `ended` (clientRunner.js builderItems: a builder that ended with no delivery, with its reason and next command) and
 * `slots` (guards.js spaceUse, the count fill uses). A task the owner holds gets no next command from these.
 */
function agentsView(queue, gates, runs, { now = Date.now(), cli = 'ravenseat', delivered = [], ended = [], slots = null } = {}) {
  const { holdOf } = require('./logic/base.js');
  const rows = (queue?.tasks ?? [])
    .filter((o) => ACTIVE.includes(o.status))
    .map((o) => {
      const from = Date.parse(o.started ?? o.picked_at ?? '');
      const where = [];
      for (const g of gates?.rows ?? []) {
        if (g.track !== o.id) continue;
        where.push(
          g.state === 'running'
            ? `runs ${g.kind ?? '?'} gates in slot ${g.slot ?? '?'}${g.lane === 'gate' ? '' : ` of the ${g.lane} lane`} (${clock(g.elapsedSec)}, running ${g.actual})`
            : `waits for a ${g.lane === 'gate' ? 'gate' : `${g.lane} lane`} slot, position ${g.position ?? '?'} (${clock(g.elapsedSec)})`,
        );
      }
      const lw = (gates?.lock?.waiters ?? []).find((w) => w.track === o.id);
      if (lw) {
        const h = gates.lock.holder;
        where.push(`waits for the evidence lock, position ${lw.position} (held by ${h ? `${h.kind ?? '?'} of ${h.track ?? '?'}` : 'nobody: next in line takes it'})`);
      }
      const run = (runs?.rows ?? []).find((r) => r.track === o.id && r.state === 'running');
      let next = run ? run.next : null;
      if (run) where.push(`run ${run.id} (${run.command}) running ${clock(run.ageSec)}`);
      const report = delivered.find((d) => d.id === o.id);
      const end = report || o.status !== 'running' ? null : ended.find((x) => x.id === o.id);
      if (report || end) {
        const [why, step] = end ? end.line.slice(end.line.indexOf(': ') + 2).split('. Next: ') : [null, `${cli} receive ${o.id}`];
        const held = Boolean(holdOf(o));
        where.push(`${report ? `delivered (${report.status}), not received yet` : `its builder has ended: ${why}`}${held ? '; held by the owner' : ''}`);
        if (!held) next ??= step ?? null;
      }
      return {
        id: o.id,
        status: o.status,
        class: o.class ?? null,
        ageSec: Number.isFinite(from) ? Math.max(0, Math.round((now - from) / 1000)) : null,
        where,
        next,
      };
    });
  if (!slots) return { rows };
  return { rows, slots: { used: slots.usedSlots, max: slots.limits.maxConcurrent, free: Math.max(0, slots.available), ids: slots.slotHolderIds, unsure: slots.countUnsure } };
}

/** The agents part as lines. Pure. */
function agentsText(v) {
  const out = [`AGENTS ${v.rows.length} active (running, picked, review)`];
  const s = v.slots;
  if (s) out.push(`SLOTS ${s.used} of ${s.max} in use${s.ids.length ? ` (${s.ids.join(', ')})` : ''}, ${s.free} free${s.unsure ? ' (not sure: what is being merged could not be read)' : ''}`);
  for (const r of v.rows) {
    const where = r.where.length ? r.where.join('; ') : r.status === 'review' ? 'delivered, no gate or run of its own now' : 'no gate or run of its own now';
    out.push(`${r.id}  ${r.status}  ${r.class ?? '-'}  ${clock(r.ageSec)}  ${where}${r.next ? `  Next: ${r.next}` : ''}`);
  }
  return out;
}

/** Which parts a flag set asks for: none or --all = every part. */
function partsOf(args) {
  const want = { gates: args.includes('--gates'), runs: args.includes('--runs'), agents: args.includes('--agents') };
  if (args.includes('--all') || (!want.gates && !want.runs && !want.agents)) return { gates: true, runs: true, agents: true };
  return want;
}

module.exports = { TEST_FILE, clock, testFiles, levelOf, plannedOf, gateRow, levelNote, gatesView, gatesText, runsView, runsText, agentsView, agentsText, partsOf };
