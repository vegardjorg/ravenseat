// =============================================================
// cli/batch.mjs: the batch queue: the batch command and its helpers (groups, packing small tasks into one track).
//
// Small tasks with batched: true wait in the batch queue; batch shows the groups and packs one into a track
// (--execute). batchGroupLine is also used by show.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// autoPack packs what is ready without being asked (BATCH-AUTO-PACK-1), through the same path as pack --auto --execute.
//
// Used by: queue.mjs (dispatch), cli/view.mjs (batchGroupLine), cli/pulse/act.mjs and cli/run.mjs (autoPack).
// Tested in: lib/__tests__/queueBatch.test.ts, queueBoardBulk.test.ts, batchByFile.test.ts (pack --by-file).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import {
  a, checkExpect, CONFIG, cut, die, FOLDER, L, missionRef, positional, read, readMission, require, val, WIDTH, withLock, write,
} from './context.mjs';
import { fromTrackWorktree } from './pulse/collect.mjs';

const HS = require('./lib/helperScan.js');
const { autoPackPlan } = require('./lib/logic/batch.js');

// ---- Batch queue ----------------------------------------------------------------------------------------
/** "K  65 / 90-120 min  [######------]  missing 25 min  (3 tasks)" for a group from queueLogic.batchGroups. */
export function batchGroupLine(g) {
  const width = 12;
  const filled = g.measure ? Math.round(Math.min(g.sum / g.measure.max, 1) * width) : 0;
  const bar = `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
  const status = g.invalid
    ? `INVALID (${g.class} cannot be packed; take it out with edit --json '{"batched":false}')`
    : g.ready
      ? g.over
        ? 'READY FOR PACKING (over the upper target: becomes several packages)'
        : 'READY FOR PACKING'
      : g.why
        ? 'NOT READY'
        : `missing ${g.measure.min - g.sum} min`;
  const measure = g.measure ? `${g.measure.min}–${g.measure.max}` : '?';
  // A group for another client says so (CX-0a fix round 1): its pack runs there too, never as an agent here.
  return `${String(g.class).padEnd(2)} ${`${g.sum} / ${measure} min`.padEnd(17)} ${bar}  ${status}  (${g.count} task(s))${g.client ? `  client ${g.client}` : ''}${g.why ? `: ${g.why}` : ''}`;
}
/** A package that cannot be packed: nothing is written. The batch command stops on it, autoPack goes on with the others. */
class PackRefused extends Error {}
const refuse = (why) => {
  throw new PackRefused(why);
};

/**
 * Packs `plan` ([{ id, parts, title, out }]) into `queue` and writes it, ALL OR NOTHING; the caller holds the lock.
 * `out` takes a single task out of the batch queue; otherwise queueLogic.batchPack. If one package fails, nothing is written
 * (PackRefused). The mission files are written first (never over an existing one), then the queue file; if the write
 * fails, the files are removed again. `beforeWrite(result)` runs just before the queue file is written.
 */
function packInto(queue, plan, { by = 'ravenseat batch pack', beforeWrite = () => {} } = {}) {
  const now = new Date().toISOString();
  const result = [];
  const files = [];
  for (const p of plan) {
    if (p.out) {
      const o = queue.tasks.find((x) => x.id === p.parts[0]);
      if (!o) refuse(`Unknown task ${p.parts[0]}. Nothing was changed.`);
      delete o.batched;
      result.push({ out: true, id: o.id, sum: p.sum });
      continue;
    }
    const file = path.join(FOLDER, 'mission', `${p.id}.md`);
    if (fs.existsSync(file)) refuse(`The mission file already exists: ${file}. Nothing was changed.`);
    if (files.some((f) => f.file === file)) refuse(`${p.id} appears twice. Nothing was changed.`);
    const texts = new Map();
    const error = [];
    for (const id of p.parts) {
      const o = queue.tasks.find((x) => x.id === id);
      if (!o) continue; // batchPack reports unknown ids
      const t = readMission(o);
      if (t.error) error.push(t.error);
      else texts.set(id, t);
    }
    if (error.length) refuse(`Nothing packed:\n  ${error.join('\n  ')}`);
    const r = L.batchPack(queue, p.parts, { newId: p.id, title: p.title, mission: missionRef(file), by, now });
    if (r.error.length) refuse(`Nothing packed (${p.id ?? 'without id'}):\n  ${r.error.join('\n  ')}`);
    const parts = p.parts.map((id) => queue.tasks.find((x) => x.id === id));
    const text = L.batchMissionText(r.new, parts, texts, now);
    files.push({ file, text });
    // FEEDBACK #77: the packed mission is the parts' text byte for byte; a hidden character in it gets one line.
    result.push({ ...r, sum: r.new.content_min, hidden: HS.hiddenCharWarning(p.id, text, 'mission') });
  }
  const written = [];
  try {
    fs.mkdirSync(path.join(FOLDER, 'mission'), { recursive: true });
    for (const f of files) {
      fs.writeFileSync(f.file, f.text, { flag: 'wx' });
      written.push(f.file);
    }
    beforeWrite(result);
    write(queue);
  } catch (e) {
    for (const f of written) fs.rmSync(f, { force: true });
    refuse(`Nothing packed: ${e?.message ?? e}`);
  }
  return result;
}

/** The batch command's packing: `planFn(queue)` gives the plan inside the lock (packInto); a refusal stops the command. */
function batchPackExecute(planFn) {
  return withLock(() => {
    const queue = read();
    // The board sends --expect-changed (the queue's version from the preview); exit 6 when the queue has changed since.
    checkExpect(queue);
    const plan = planFn(queue);
    if (!plan.length) die('No groups in the batch queue are ready for packing. Nothing was changed.');
    try {
      return packInto(queue, plan);
    } catch (e) {
      if (!(e instanceof PackRefused)) throw e;
      return die(e.message);
    }
  });
}

/**
 * BATCH-AUTO-PACK-1: the queue packs its own batch queue, in every pulse (cli/pulse/act.mjs autoPackStep) and before fill
 * picks (cli/run.mjs), while autonomy.transitions is safe or full. What is packed: logic/batch.js autoPackPlan. One
 * package per lock and per changelog entry, planned again inside the lock: a pulse and a fill at the same time make one
 * pack, and `ravenseat undo` takes one back. A refused package leaves nothing written and the others go on.
 * @param {object} [queue] the queue as just read (a look before the lock is taken)
 * @returns {{ lines: string[], skips: { task: string, kind: 'skip', reason: string }[], changed: boolean }} `skips` are
 *   decisions for lib/autonomyLog.js, which prints each once.
 */
export function autoPack(queue = read()) {
  const out = { lines: [], skips: [], changed: false };
  if (require('./lib/autonomy.js').modeOf(CONFIG) === 'off') return out;
  // A track's branch must not decide what a pack says: readMission looks in the worktree first.
  if (fromTrackWorktree()) return out;
  const except = new Set();
  const skip = (parts, why) => {
    for (const id of parts) except.add(id);
    out.skips.push({ task: parts.join(', '), kind: 'skip', reason: String(why).replace(/\s*\n\s*/g, ' ') });
  };
  const plan = (q) => {
    const left = [];
    const proposed = autoPackPlan(q, { taken: missionTaken, except, left });
    for (const x of left) if (x.refused) skip(x.parts, x.why);
    return proposed;
  };
  if (!plan(queue).length) return out; // the usual pulse: no lock taken
  // Each turn packs a package or adds it to `except`, so the plan runs out.
  for (let more = true; more; ) {
    more = withLock(() => {
      const q = read();
      const [p] = plan(q);
      if (!p) return false;
      const before = L.cloneJson({ tasks: q.tasks ?? [], projects: q.projects ?? {} });
      let entry = null;
      try {
        const [r] = packInto(q, [{ ...p, title: null }], {
          by: AUTO_PACK_BY,
          beforeWrite: ([x]) => {
            const changes = L.bulkDiff(before, q);
            // bulkDiff leaves a new task out; undo cancels it (logic/edit.js undoablePack).
            if (x.new) changes.push({ id: x.new.id, field: 'status', before: 'cancelled', after: x.new.status });
            changes.push(...(x.focus ?? [])); // the parts' focus steps, which the pack took over
            entry = L.logChange(q, { by: AUTO_PACK_BY, action: 'batch pack', changes });
          },
        });
        out.changed = true;
        out.lines.push(`AUTO PACK: ${batchExecutedLine(r).replace(/\.$/, '')}; undo: ravenseat undo --nr ${entry.nr}`);
        if (r.hidden) out.lines.push(r.hidden);
      } catch (e) {
        if (!(e instanceof PackRefused)) throw e;
        skip(p.parts, e.message);
      }
      return true;
    });
  }
  return out;
}
const AUTO_PACK_BY = 'ravenseat batch pack (auto)';
/** One line per executed package (or task taken out of the batch queue). */
function batchExecutedLine(p) {
  if (p.out) return `${p.id}: taken out of the batch queue (${p.sum} min alone).`;
  return (
    `Packed ${p.new.id} (${p.new.class}, ${p.sum} min, status ${p.new.status}) from ${p.cancelled.join(', ')} ` +
    `(cancelled); mission ${p.new.mission}` +
    (p.redirected.length ? `; depends_on repointed in ${p.redirected.join(', ')}` : '') +
    // IN-10c #4: the parts' bonus findings are in the new mission, owned files, title and minutes.
    (p.bonuses ? `; ${p.bonuses} bonuses taken along` : '') +
    '.'
  );
}

/** The executed line, then the hidden character warning when the packed mission has one (FEEDBACK #77). */
function printExecuted(p) {
  console.log(batchExecutedLine(p));
  if (p.hidden) console.log(p.hidden);
}

// ---- Packing by hot file (BATCH-BYFILE) -------------------------------------------------------------------
// Load review 10.12 (section 10.4): each task costs a gate cycle, a review and about $8 whatever its size. Review rests
// and b/c/d follow-ups were packed by the task they came from (and batched tasks by project and class), so three small
// changes to gates.mjs from three origins were three tracks, three gates and WIRE hand-offs between them.
// `batch pack --by-file` packs them by the owned file they share: one track per hot file group. It only proposes;
// --execute packs through the same all-or-nothing path as pack --auto (batchPackExecute, logic batchPack).

/** At 7 or more owned files the fix-round rate rises from 16% to 46% (load review 11.2); a package stays under it. */
const BY_FILE_MAX_FILES = 7;
/** The fixed cost a track removes, as the load review measured it (an estimate, never billed). */
const BY_FILE_TRACK_USD = 8;
const REVIEW_REST_LABEL = 'review-rest';

const isReviewRest = (o) =>
  (Array.isArray(o.labels) && o.labels.includes(REVIEW_REST_LABEL)) || /^Review rest\b/.test(String(o.title ?? ''));
const normFile = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');
const ownedSet = (o) => [...new Set((o.owned_files ?? []).map(normFile).filter(Boolean))];

/**
 * The tasks --by-file may pack: waiting or proposed, class K, D or U, no migration, not deliberately its own track,
 * with owned files, and small: in the batch queue, a review rest, or an explicit content_min under the class's lower
 * target (a b/c/d follow-up is usually that). A task without content_min is not taken for small.
 */
function byFileCandidate(o) {
  if (!o || L.isExternalRow(o)) return false;
  if (o.status !== 'waiting' && o.status !== 'proposed') return false;
  const measure = L.BATCH_MEASURE[o.class];
  if (!measure || L.hasMigr(o)) return false;
  if (typeof o.own_track === 'string' && o.own_track.trim()) return false;
  if (!ownedSet(o).length) return false;
  return (
    L.inBatchQueue(o) ||
    isReviewRest(o) ||
    (typeof o.content_min === 'number' && o.content_min < measure.min)
  );
}

/**
 * FILL-MSG-1: an id whose mission file already exists is taken, also when no task carries it (a cancelled or undone
 * pack left the file): batchPackExecute refuses to write over it, so the auto ids skip it.
 */
function missionTaken(id) {
  return fs.existsSync(path.join(FOLDER, 'mission', `${id}.md`));
}

/** A free id for a by-file package: the project's first prefix + "F<n>" (VA-F1), otherwise BYFILE-<n>. */
function byFileId(pid, register, used, taken = missionTaken) {
  const pre = register?.[pid]?.prefixes?.[0];
  const base = pre ? (/[-._]$/.test(pre) ? pre : `${pre}-`) : 'BYFILE-';
  for (let n = 1; ; n++) {
    const id = `${base}F${n}`;
    if (!used.has(id) && !taken(id)) return id;
  }
}

/**
 * The by-file plan over the queue. Groups never mix project, class, client or open owner questions (batchPack refuses
 * those). Within a group the hottest file (most unpacked candidates own it, ties by name) is taken first; its tasks are
 * filled first-fit in id order into packages up to the class's upper target and under 7 owned files. A package of one
 * goes back to the pool (it may share another file); the file is not tried again. Each package is tried on a copy of
 * the queue with batchPack, so one that would be refused (a cycle) is dropped with its reason, never half executed.
 * Deterministic; changes nothing.
 * @returns {{ packages: {id, pid, class, file, parts, sum, files, rests, origins}[], dropped: string[], candidates: number, rests: number }}
 */
function byFilePlan(queue) {
  const register = queue.projects ?? {};
  const tasks = queue.tasks ?? [];
  // An archived task's id is taken too (add refuses it; audit 11.12).
  const used = new Set([...tasks.map((o) => o.id), ...Object.keys(queue.archived ?? {})]);
  const candidates = tasks.filter(byFileCandidate);
  const groups = new Map();
  for (const o of candidates) {
    const pid = L.projectFor(o, register);
    const key = [pid, o.class, String(o.client ?? o.runner ?? '').trim().toLowerCase(), L.openQuestion(o, queue.resolved).join(',')].join('\u0000');
    if (!groups.has(key)) groups.set(key, { pid, class: o.class, tasks: [] });
    groups.get(key).tasks.push(o);
  }
  const packages = [];
  const dropped = [];
  for (const key of [...groups.keys()].sort()) {
    const g = groups.get(key);
    const max = L.BATCH_MEASURE[g.class].max;
    const pool = [...g.tasks].sort((x, y) => x.id.localeCompare(y.id));
    const tried = new Set();
    for (;;) {
      const count = new Map();
      for (const o of pool) for (const f of ownedSet(o)) if (!tried.has(f)) count.set(f, (count.get(f) ?? 0) + 1);
      const hot = [...count.entries()].filter(([, n]) => n > 1).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];
      if (!hot) break;
      const file = hot[0];
      tried.add(file);
      const open = [];
      for (const o of pool.filter((x) => ownedSet(x).includes(file))) {
        const min = Number(o.content_min ?? 30) || 0;
        const files = ownedSet(o);
        const fit = open.find(
          (p) => p.sum + min <= max && new Set([...p.files, ...files]).size < BY_FILE_MAX_FILES,
        );
        if (fit) {
          fit.parts.push(o);
          fit.sum += min;
          fit.files = [...new Set([...fit.files, ...files])];
        } else open.push({ parts: [o], sum: min, files });
      }
      for (const p of open.filter((x) => x.parts.length > 1)) {
        for (const o of p.parts) pool.splice(pool.indexOf(o), 1);
        const id = byFileId(g.pid, register, used);
        used.add(id);
        packages.push({
          id,
          pid: g.pid,
          class: g.class,
          file,
          parts: p.parts.map((o) => o.id),
          sum: p.sum,
          files: p.files.sort(),
          rests: p.parts.filter(isReviewRest).length,
          origins: new Set(p.parts.map((o) => o.source ?? o.id)).size,
        });
      }
    }
  }
  // Try the packages in order on ONE running copy, as --execute applies them: what batchPack would refuse is dropped
  // here with its reason. Each on its own copy missed a cycle across two packages, which --execute then refused as a
  // whole after the preview had listed it (audit 11.12).
  const kept = [];
  let probe = structuredClone(queue);
  for (const p of packages) {
    const trial = structuredClone(probe);
    const r = L.batchPack(trial, p.parts, { newId: p.id, title: null, mission: 'x.md', by: 'probe' });
    if (r.error.length) dropped.push(`${p.parts.join(' ')}: ${r.error.join('; ')}`);
    else {
      kept.push(p);
      probe = trial;
    }
  }
  return {
    packages: kept,
    dropped,
    candidates: candidates.length,
    rests: candidates.filter(isReviewRest).length,
  };
}

/** The title of a by-file package: the hot file and the parts. */
const byFileTitle = (p) => cut(`Packed by file ${p.file}: ${p.parts.join(', ')}`, 100);

/** `batch pack --by-file [--execute] [--json]`. */
function cmdBatchByFile(execute, json = false) {
  const plan = byFilePlan(read());
  if (json && !execute) {
    console.log(JSON.stringify({ ok: true, dry: true, ...plan }));
    return;
  }
  if (!plan.packages.length) {
    if (json) {
      console.log(JSON.stringify({ ok: true, dry: !execute, packed: [], ...plan }));
      return;
    }
    console.log('No two small tasks or review rests share an owned file. Nothing to pack by file.');
    for (const d of plan.dropped) console.log(cut(`  not packable: ${d}`, WIDTH));
    return;
  }
  const n = plan.packages.reduce((s, p) => s + p.parts.length, 0);
  const saved = n - plan.packages.length;
  const rests = plan.packages.reduce((s, p) => s + p.rests, 0);
  if (!json) {
    console.log(
      `BY_FILE: ${n} task(s) into ${plan.packages.length} track(s), ${saved} gate cycle(s) saved ` +
        `(about $${saved * BY_FILE_TRACK_USD} at $${BY_FILE_TRACK_USD} a track; an estimate). ` +
        `Of ${plan.candidates} small task(s) and rest(s) that can be packed, review rests: ${rests} of ${plan.rests} waiting.`,
    );
  }
  if (!execute) {
    console.log('Proposed (execute all with ravenseat batch pack --by-file --execute):');
    for (const p of plan.packages)
      console.log(
        cut(
          `  ${p.file}  ${p.class}, ${p.sum} min, ${p.files.length} file(s), ${p.origins} origin(s): ` +
            `ravenseat batch pack ${p.parts.join(' ')} --id ${p.id}`,
          WIDTH,
        ),
      );
    for (const d of plan.dropped) console.log(cut(`  not packable: ${d}`, WIDTH));
    return;
  }
  // Recomputed inside the lock, so the packages match the queue that is written.
  const r = batchPackExecute((queue) =>
    byFilePlan(queue).packages.map((p) => ({ id: p.id, parts: p.parts, title: byFileTitle(p), out: false })),
  );
  if (json) {
    console.log(JSON.stringify({ ok: true, dry: false, packed: r.map((p) => ({ id: p.new?.id ?? p.id, parts: p.cancelled ?? [p.id] })) }));
    return;
  }
  for (const p of r) printExecuted(p);
}

/** `ravenseat batch` (the usage is at the top of queue.mjs). */
export function cmdBatch() {
  // Batch queue. Without arguments: the groups with their sum against the target. `pack`: one new track from the given ids, or
  // proposals for the ready groups (--auto), executed only with --execute.
  if (a[1] !== 'pack') {
    if (a[1])
      die('batch [pack <id> <id> ... --id <new-id> [--title "..."] | pack --auto [--execute] | pack --by-file [--execute]]');
    const queue = read();
    const gr = L.batchGroups(queue);
    if (!gr.length) {
      console.log('The batch queue is empty (add small, non-blocking tasks with "batched": true).');
    } else {
      const n = gr.reduce((s, g) => s + g.count, 0);
      const min = gr.reduce((s, g) => s + g.sum, 0);
      console.log(
        `BATCH_QUEUE: ${n} task(s), ${min} content minutes in ${gr.length} group(s). Target per class: ` +
          Object.entries(L.BATCH_MEASURE)
            .map(([k, m]) => `${k} ${m.min}–${m.max} min`)
            .join(', ') +
          '. Ready when batch pack --auto makes a package.',
      );
      let previousPid = null;
      for (const g of gr) {
        if (g.pid !== previousPid) {
          console.log(cut(`\n${g.pid}${g.title ? `  ${g.title}` : ''}`, WIDTH));
          previousPid = g.pid;
        }
        console.log(cut(`  ${batchGroupLine(g)}`, WIDTH));
        for (const f of g.features) {
          console.log(cut(`    ${f.feature} (${f.sum} min)`, WIDTH));
          for (const id of f.ids) {
            const o = g.tasks.find((x) => x.id === id);
            const col = `      ${o.id.padEnd(14)} ${`${o.content_min} min`.padEnd(8)} ${o.status === 'proposed' ? 'proposed ' : ''}`;
            console.log(col + cut(o.title, WIDTH - col.length));
          }
        }
        if (g.common_files.length)
          console.log(cut(`    shared files: ${g.common_files.join(', ')}`, WIDTH));
      }
      if (gr.some((g) => g.ready))
        console.log('\nSuggested packages: ravenseat batch pack --auto (executed with --execute).');
    }
  } else if (a.includes('--by-file')) {
    cmdBatchByFile(a.includes('--execute'), a.includes('--json'));
  } else if (a.includes('--auto')) {
    const execute = a.includes('--execute');
    const json = a.includes('--json');
    const rawMaxFiles = val('--max-files');
    let maxFiles = BY_FILE_MAX_FILES - 1;
    if (rawMaxFiles != null) {
      const trimmed = String(rawMaxFiles).trim();
      if (!/^\d+$/.test(trimmed)) die('--max-files must be a non-negative integer (0 = unlimited).');
      maxFiles = Number(trimmed);
    }
    const opts = { taken: missionTaken, maxFiles: maxFiles || null, checkCycles: true };
    let left = [];
    const proposed = L.batchSuggestion(read(), { ...opts, left });
    const printLeft = () => {
      for (const x of left) console.log(cut(`  not packed: ${x.parts.join(', ')}: ${x.why}`, WIDTH));
    };
    if (json && !execute) {
      console.log(JSON.stringify({ ok: true, dry: true, maxFiles: maxFiles || null, proposed, left }));
      return;
    }
    if (!proposed.length) {
      if (json) {
        console.log(JSON.stringify({ ok: true, dry: !execute, maxFiles: maxFiles || null, packed: [], proposed: [], left }));
        return;
      }
      console.log('No groups in the batch queue are ready for packing.');
      printLeft();
    } else if (!execute) {
      console.log(`Proposed (${proposed.length}; execute all with ravenseat batch pack --auto --execute):`);
      for (const f of proposed)
        console.log(
          f.out
            ? `  ${f.pid} ${f.class}: ${f.parts[0]} has ${f.sum} min alone; take it out: ` +
                `ravenseat edit ${f.parts[0]} --json '{"batched":false}'`
            : `  ${f.pid} ${f.class}, ${f.sum} min${f.files ? `, ${f.files} file(s)` : ''}: ravenseat batch pack ${f.parts.join(' ')} --id ${f.id}`,
        );
      printLeft();
    } else {
      // All the proposals in one write under the lock: all or nothing (the proposals are recomputed inside the lock).
      const r = batchPackExecute((queue) => {
        left = [];
        return L.batchSuggestion(queue, { ...opts, left }).map((f) => ({ ...f, title: null }));
      });
      if (json) {
        console.log(JSON.stringify({ ok: true, dry: false, packed: r.map((p) => ({ id: p.new?.id ?? p.id, out: !!p.out, parts: p.cancelled ?? [p.id] })), left }));
        return;
      }
      for (const p of r) printExecuted(p);
      printLeft();
    }
  } else {
    const ids = positional(2, ['--id', '--title', '--expect-changed', '--by', '--max-files']);
    const newId = val('--id');
    if (!ids.length || !newId) die('batch pack <id> <id> ... --id <new-id> [--title "..."]');
    const r = batchPackExecute(() => [
      { id: newId, parts: ids, title: val('--title') ?? null, out: false },
    ]);
    for (const p of r) printExecuted(p);
  }
}
