// =============================================================
// logic/conflicts.js: ownership conflicts between tasks, the blockers, and the per-list lookups.
//
// fileOverlap, conflictPart, conflict and conflictsWithActive (two tasks cannot own the same file, DB object or shared
// patch, and with ownership.sharedPatchCollides a path in one task's shared_patch counts as a file the other owns),
// blockerParts and blockers (dependencies, owner questions, open blocks, batch queue, conflicts), and the
// lookups built on the fast index (perIdFor, activeFor, childrenMap, successors, lockUpCount).
//
// Part of the queueLogic.js split: lib/queueLogic.js re-exports every name, so callers keep requiring queueLogic.js.
// Used by queueLogic.js (the facade) and by logic/ranking.js, commits.js, batch.js, focus.js, select.js, pick.js,
// external.js, cloud.js, classify.js.
// Tested in lib/__tests__/queueBoardState.test.ts, queueLogic.test.ts and queueBoard.test.ts (through queueLogic.js).
// =============================================================

const {
  ACTIVE,
  isExternalRow,
  BATCHED_BLOCKER,
  isBatched,
  cfg,
  cutText,
  stuckBlockOf,
  openBlockOf,
  baseBranch,
  queueBranch,
} = require('./base.js');
const { indexFor } = require('./projects.js');
const { LOCKS } = require('../lockfiles.js');

/** Normalizes a path: slashes, no leading ./. */
function norm(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Do two file ownerships overlap? An entry that ends in "/" owns the whole folder.
 * Exact path otherwise. (Deliberately simple: glob patterns would give false security.)
 */
function fileOverlap(a, b) {
  // Without case, as mergeGuard.js and hotspots: Src/A.js is src/a.js on Windows and macOS, so two owners of the same
  // file were let through (audit 11.12). On Linux it only makes two near-same names wait on each other.
  const x = norm(a).toLowerCase();
  const y = norm(b).toLowerCase();
  if (x === y) return true;
  if (x.endsWith('/') && y.startsWith(x)) return true;
  if (y.endsWith('/') && x.startsWith(y)) return true;
  return false;
}

/**
 * The comparison key for a DB object in `owner_db`: lower case, without quotes, without the default schema (`public.`)
 * and without an argument list. `users` and `public.users` are the same table, and `fn(uuid)` and `fn` the same
 * function name (two overloads of one function are treated as one: a false conflict only costs a wait, a missed one a
 * broken migration). Another schema stays: `auth.users` is not `users`.
 */
function dbKey(s) {
  return String(s ?? '')
    .trim()
    .replace(/"/g, '')
    .toLowerCase()
    .replace(/\s*\(.*$/, '')
    .replace(/^public\./, '');
}

/**
 * How a read overlap is handled (config `reads.mode`): "wait" (the default) makes it a conflict like a shared file, so
 * the reader starts after the owner is done; "warn" lets it start and names the overlap (fill, start, explain and the
 * mission).
 */
function readsMode() {
  return cfg()?.reads?.mode === 'warn' ? 'warn' : 'wait';
}

/**
 * A read overlap between a candidate and an active task, or null. Both ways: the candidate reads a file the active task
 * owns (and is changing), or the candidate would change a file the active task reads. Two readers never overlap, and
 * `reads` never counts as ownership anywhere else (the merge guard, the hints and the ranking only look at owned_files).
 * `sameRound`: `active` was chosen in this round (selectNext) and starts together with the candidate, so its reads count
 * although it still has the status waiting.
 * @param {{ sameRound?: boolean }} [opts]
 * @returns {{ type: 'reads', name: string, with: string, text: string } | null}
 */
function readsPart(candidate, active, ownerText = () => active.id, { sameRound = false } = {}) {
  for (const f of candidate.reads ?? []) {
    for (const g of claimOf(active)) {
      if (fileOverlap(f, g))
        return { type: 'reads', name: norm(f), with: active.id, text: `reads ${norm(f)}, which ${ownerText()} is changing` };
    }
  }
  // HF-5 (flow audit 12.12): the active task's reads matter only while it still works (running or picked). A task in
  // review or waiting for a fix round has read what it needed; its reads no longer hold back a new start. (The other way
  // round stays: a file a task in review owns is still being changed until it merges.)
  const working = sameRound || active.status === 'running' || active.status === 'picked';
  for (const f of working ? (active.reads ?? []) : []) {
    for (const g of candidate.owned_files ?? []) {
      if (fileOverlap(f, g))
        return { type: 'reads', name: norm(f), with: active.id, text: `${ownerText()} reads ${norm(f)}, which this task would change` };
    }
  }
  return null;
}

/** The read overlaps with each active task, in either mode (the warnings in "warn" mode use them). */
function readsOverlaps(o, tasks) {
  const out = [];
  for (const a of activeFor(tasks)) {
    if (a.id === o.id) continue;
    const r = readsPart(o, a);
    if (r) out.push(r);
  }
  return out;
}

/**
 * Does a path in shared_patch collide with another task's owned_files (config ownership.sharedPatchCollides, default
 * on)? `opts.sharedPatchCollides` overrides the config (the tests, and a caller that already read it).
 */
function sharedPatchCollides(opts = {}) {
  if (typeof opts.sharedPatchCollides === 'boolean') return opts.sharedPatchCollides;
  return cfg()?.ownership?.sharedPatchCollides !== false;
}

// ---- Soft lock (LOCK-SOFT-1, owner 15.12) ---------------------------------------------------------------------
// Tasks merge one at a time, and the second merge syncs the base in a staging copy, so two tasks that own the same
// ordinary file can run at once: the overlap is a NOTE (SOFT LOCK), not a block. A HARD lock (the old block) stays for
// the files where a hand merge is costly or unsafe: migrations, CLAUDE*.md and README.md, hotspots, and the config list
// `locks.hard` (ratchet and budget files, dependency and lock files,
// generated files). A protected path is soft (SEC-EASE-2; `locks.protectedHard: true` makes it hard again, with the
// LOCK-SOFT-3 rule below). `locks.mode: "hard"` is the off switch (every overlap blocks, as before); a config without the
// `locks` key is soft (LOCK-SOFT-2, see locksMode). DB objects (owner_db),
// shared patches and hotspot_patch are always hard: they are handled below the file loop and never soft.

/** The default `locks.hard` list (inList rules of lib/mergeGuard.js: "folder/", "dir/file", a bare name, a glob). */
const DEFAULT_HARD_LOCKS = Object.freeze([
  // Ratchet and budget files: two tasks that both raise a count or a budget give a wrong sum after a text merge.
  'tests/guards/*.test.mjs',
  'tests/guards/*.baseline.json',
  '**/settingsRegistry.test.ts',
  '**/e2eFiles.baseline.json',
  // Dependency and lock files. LANG-LOCKS-1: the lock files of every language lib/lockfiles.js knows (Cargo.lock, go.sum,
  // uv.lock …), as bare names, so one in a subfolder counts too. requirements.txt is written by hand there: not one.
  'package.json',
  ...new Set(LOCKS.flatMap(([, locks]) => locks).filter((f) => f !== 'requirements.txt')),
  // Generated files: a hand merge of generated output is never right; the generator runs again instead.
  '**/__snapshots__/',
  '**/*.snap',
  '**/generated/',
  '**/*.generated.*',
  '**/*.min.js',
]);

/** Always hard on top of the protected paths (owner 15.12): the instruction files and the README in any folder. */
const HARD_FLOOR = Object.freeze(['CLAUDE*.md', 'README.md']);

// ---- Protected source is soft (LOCK-SOFT-3, 16.12) --------------------------------------------------------------
// Protection decides who must approve a MERGE of a path (lib/mergeGuard.js), not who may work on it at once: tasks
// merge one at a time and the second syncs the base in a staging copy. So a protected path is soft when it is ordinary
// program source in a protected code folder, and hard otherwise. The rule, per path:
//   - every protected entry it matches (the floor CORE_PROTECTED plus protectedPaths) is a plain FOLDER entry ("x/",
//     no glob): a named file ("CLAUDE.md", "package.json") or a glob ("vitest.config.*") keeps it hard;
//   - its file name has a program source extension (SOURCE_EXT): config, data and text files (.json, .md, .yml, a hook
//     without an extension) in the folder stay hard;
//   - no folder or file name on the path starts with "." (.claude/, .githooks/, .husky/, .github/, .vscode/, .cursor/:
//     tool folders that steer agents or run code on commit or open stay hard);
//   - it is not under PROTECTED_HARD_FOLDERS (the plugin's hooks, agents, skills, the catalog and the lint rules: they
//     steer agents or run inside every gate);
//   - its file name does not start with "hook-" (a hook script in the code folder runs on every tool call: hard).
// So scripts/orchestrator/ and plugin/scripts/orchestrator/ (and any project folder entry) make their source files soft.
// A project makes such a file hard again with locks.hard (checked first in isHardPath).

/** Program source extensions: a file with one of these in a protected code folder is soft (see above). */
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kts?|cs|php|swift)$/i;

/** Protected folders whose files stay hard even when they are source: hooks, agents, skills, catalog, lint rules. */
const PROTECTED_HARD_FOLDERS = Object.freeze([
  'plugin/hooks/',
  'plugin/agents/',
  'plugin/skills/',
  'plugin/.claude-plugin/',
  'docs/queue/catalog/',
  '.ravenseat/queue/catalog/',
  'eslint-rules/',
]);

/**
 * Is a protected path ordinary program source in a protected code folder (soft under LOCK-SOFT-3)? Only meaningful for
 * a path that is protected; the caller checks that first.
 * @param {string} path normalised
 * @param {string[]} protectedList the project's list (CORE_PROTECTED is added here)
 */
function isProtectedSource(path, protectedList) {
  const G = require('../mergeGuard.js');
  if (path.endsWith('/') || !SOURCE_EXT.test(path)) return false;
  if (path.split('/').some((seg) => seg.startsWith('.'))) return false;
  if (G.inList(path, PROTECTED_HARD_FOLDERS)) return false;
  // cicd-RV49 (LOCK-SOFT-3 review gap L1, "hooks stay hard"): a hook script in the code folder (hook-*.mjs next to the
  // orchestrator's source) runs on every tool call, so it stays hard like the hook folders above.
  if (/^hook-/i.test(path.split('/').pop() ?? '')) return false;
  const hits = [...G.CORE_PROTECTED, ...(protectedList || [])].filter((e) => G.inList(path, [e]));
  return hits.length > 0 && hits.every((e) => norm(e).endsWith('/') && !/[*?]/.test(e));
}

/**
 * The lock mode (config `locks.mode`): "soft" or "hard" (every file overlap blocks, as before). Soft is the code default
 * (LOCK-SOFT-2, owner 15.12): a config without the key, or with any other value, is soft; only "hard" gives hard.
 * A typo ("HARD", "hrad") is not silent: ravenseat doctor's config check names any mode other than soft or hard
 * (cli/doctor.mjs, DOCTOR-LOCKS-KEY-1), so the weaker soft reading is visible there.
 */
function locksMode(c = cfg()) {
  return c?.locks?.mode === 'hard' ? 'hard' : 'soft';
}

/** The `locks.hard` list: the config's list when it is one (it replaces the default), else DEFAULT_HARD_LOCKS. */
function hardLocks(c = cfg()) {
  const v = c?.locks?.hard;
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [...DEFAULT_HARD_LOCKS];
}

/**
 * Is a path hard-locked: a migration, a hotspot, CLAUDE*.md/README.md or a `locks.hard` entry? A protected path is
 * soft since SEC-EASE-2 (locks.protectedHard true: hard again unless program source in a protected code folder). A
 * folder entry ("docs/") is judged on its own name, so a folder that is itself covered (a migrations folder, a protected
 * folder) is hard; the caller treats a folder-to-folder overlap as hard anyway.
 * @param {string} p
 * @param {object} [c] the config (default cfg())
 */
function isHardPath(p, c = cfg()) {
  const G = require('../mergeGuard.js');
  const H = require('../hotspots.js');
  const path = norm(p);
  if (G.isMigrationPath(path, c?.migrations ?? null)) return true;
  const protectedList = Array.isArray(c?.protectedPaths) ? c.protectedPaths : require('../queueConfig.js').STANDARD.protectedPaths;
  // SEC-EASE-2 (owner 17.12): a protected path is a soft lock like any other file (protection decides who may merge a
  // change, lib/mergeGuard.js, not who may work on it at once). locks.protectedHard true restores the hard lock on
  // protected paths (LOCK-SOFT-3 rule: protected program source in a code folder still soft).
  if (c?.locks?.protectedHard === true && G.isProtected(path, protectedList) && !isProtectedSource(path, protectedList)) return true;
  if (G.inList(path, HARD_FLOOR)) return true;
  if (H.isHotspot(path, H.hotspotsOf(c))) return true;
  return G.inList(path, hardLocks(c));
}

/**
 * The lock of one file overlap (fileOverlap(a, b) is true): "hard" or "soft". In mode hard always hard. The path judged
 * is the concrete file (the side that is not a folder); two folder claims are hard (a folder can hold anything).
 */
function overlapLock(a, b, c = cfg()) {
  if (locksMode(c) === 'hard') return 'hard';
  const x = norm(a);
  const y = norm(b);
  const xFolder = x.endsWith('/');
  const yFolder = y.endsWith('/');
  if (xFolder && yFolder) return 'hard';
  const file = xFolder ? y : x;
  return isHardPath(file, c) || (xFolder && isHardPath(x, c)) || (yFolder && isHardPath(y, c)) ? 'hard' : 'soft';
}

/**
 * The refusal text of a hard file overlap (GATE-OWN-1). A folder claim that blocks a file says so, since the cure is to
 * narrow a claim, not to wait: "tests/guards/ (folder) is owned by KS-S15; narrow one of them to files". Two exact paths
 * keep the old "file X is owned by Y".
 * @param {string} f the candidate's path  @param {string} g the active task's path  @param {string} owner
 */
function fileClaimText(f, g, owner) {
  const x = norm(f);
  const y = norm(g);
  if (y.endsWith('/')) return `${y} (folder) is owned by ${owner}; narrow one of them to files`;
  if (x.endsWith('/')) return `file ${y} is owned by ${owner}, inside the folder ${x} this task owns; narrow one of them to files`;
  return `file ${x} is owned by ${owner}`;
}

/**
 * Is the row an area a developer keeps (`pick --area`, lib/ownArea.js)? The one check for it: only a record outside the
 * queue is one, so an `area` field on a task never takes the task's own locks away.
 */
const isArea = (o) => isExternalRow(o) && !!o.area;

/** The SOFT LOCK note text for a file another task also owns. */
function softLockText(file, id) {
  return `SOFT LOCK: ${file} is also owned by ${id}; merge one at a time, the second may need a hand merge`;
}

/**
 * The soft overlaps between a candidate and an active task: [{ type: 'soft', name, with, text }], one per file of the
 * candidate (the first overlapping claim). Empty in mode hard (there an overlap is a conflict).
 */
function softLockParts(candidate, active, c = cfg()) {
  // An area holds or does not (conflictPart): it never merges anything, so there is no merge order to note.
  if (isArea(active) || locksMode(c) === 'hard' || !candidate.owned_files?.length) return [];
  const held = claimOf(active);
  const out = [];
  for (const f of candidate.owned_files) {
    for (const g of held) {
      if (fileOverlap(f, g) && overlapLock(f, g, c) === 'soft') {
        out.push({ type: 'soft', name: norm(f), with: active.id, text: softLockText(norm(f), active.id) });
        break;
      }
    }
  }
  return out;
}

/** The soft overlaps of a task with each active task (activeFor, itself left out), in the order of the active ones. */
function softLockOverlaps(o, tasks) {
  if (!o || locksMode() === 'hard') return [];
  const out = [];
  for (const a of activeFor(tasks)) {
    if (a === o || a.id === o.id) continue;
    out.push(...softLockParts(o, a));
  }
  return out;
}

/** The SOFT LOCK lines start, fill and next print for a task (empty when it overlaps no active task). */
function softLockLines(o, tasks) {
  // AUTO-PARK-2 item 2: plus the notes on files a parked task still changes on its unmerged branch.
  return [...softLockOverlaps(o, tasks).map((s) => s.text), ...(o ? parkedDiffNotes(o, tasks) : [])];
}

/**
 * The files among `paths` (for example the files a merge stopped on) that are soft-locked: not hard (isHardPath) and in
 * mode soft. Merge counts a stop on one in the follow entry F-LOCK-SOFT-1, so the owner sees what the soft lock costs.
 */
function softConflictFiles(paths, c = cfg()) {
  if (locksMode(c) === 'hard') return [];
  return (paths ?? []).map(norm).filter((p) => p && !p.endsWith('/') && !isHardPath(p, c));
}

/**
 * First conflict between a candidate and an active task, with the details (the guard rules on the board need
 * who and what, not just the text), or null.
 *
 * LOCK-SOFT-1: a file overlap that is soft (overlapLock) is not a conflict; softLockParts names it instead.
 *
 * B4 (review G3): owned_files used to be compared only with owned_files and shared_patch only with shared_patch, so
 * one task could own a file while another listed the same path in shared_patch, and both ran at once. With
 * ownership.sharedPatchCollides (the default) a shared_patch path that overlaps the other task's owned_files is a file
 * conflict, both ways. A shared_patch entry that is a function name matches no owned path, so it changes nothing.
 * An area a developer keeps (isArea) has its own rule on the same files: lib/ownArea.js
 * areaPart. It holds only a task that has not started, and ends at its time.
 * @param {{ sharedPatchCollides?: boolean, sameRound?: boolean, now?: number }} [opts] sharedPatchCollides overrides the
 *   config value; sameRound: both tasks start in one round (readsPart); now: the time an area's end is compared with
 * @returns {{ type: 'file'|'db'|'patch'|'hotspot'|'reads', name: string, with: string, text: string } | null}
 */
function conflictPart(candidate, active, opts = {}) {
  if (isArea(active))
    return require('../ownArea.js').areaPart(candidate, active, { now: opts.now, sharedPatch: sharedPatchCollides(opts) });
  // A record outside the queue (external add) is named after the session or person, so the blocker says who is working.
  // The text is built only when there actually is a conflict (conflictPart is called for every pair).
  const ownerText = () =>
    isExternalRow(active)
      ? `${active.id} (work outside the queue: ${active.external_name ?? '?'})`
      : active.id;
  // LOCK-SHRINK-1: the active side holds its claim (claimOf: the branch diff for a review task with no agent); the
  // candidate keeps its full owned_files.
  const held = candidate.owned_files?.length ? claimOf(active) : [];
  for (const f of candidate.owned_files ?? []) {
    for (const g of held) {
      if (fileOverlap(f, g) && overlapLock(f, g) === 'hard')
        return {
          type: 'file',
          name: norm(f),
          with: active.id,
          text: fileClaimText(f, g, ownerText()),
        };
    }
  }
  // B4: a shared_patch path against the other side's owned_files, both ways (only when one side has a shared_patch).
  if ((candidate.shared_patch?.length || active.shared_patch?.length) && sharedPatchCollides(opts)) {
    for (const f of candidate.shared_patch ?? []) {
      for (const g of claimOf(active)) {
        if (fileOverlap(f, g))
          return { type: 'file', name: norm(f), with: active.id, text: `file ${norm(f)} is owned by ${ownerText()}` };
      }
    }
    for (const g of candidate.owned_files ?? []) {
      for (const f of active.shared_patch ?? []) {
        if (fileOverlap(g, f))
          return {
            type: 'file',
            name: norm(g),
            with: active.id,
            text: `file ${norm(g)} is in the shared_patch of ${ownerText()}`,
          };
      }
    }
  }
  // The sets are built only when the candidate has something to compare (most have empty lists).
  const dbCandidate = candidate.owner_db ?? [];
  const dbActive = dbCandidate.length
    ? new Set((active.owner_db ?? []).map(dbKey))
    : null;
  for (const d of dbCandidate) {
    if (dbActive.has(dbKey(d)))
      return {
        type: 'db',
        name: d,
        with: active.id,
        text: `DB function ${d} is owned by ${ownerText()}`,
      };
  }
  // One dynamic patch of each shared function at a time (e.g. a common export or anonymization function).
  const patchCandidate = candidate.shared_patch ?? [];
  const patchActive = patchCandidate.length
    ? new Set((active.shared_patch ?? []).map((s) => s.toLowerCase()))
    : null;
  for (const d of patchCandidate) {
    if (patchActive.has(d.toLowerCase()))
      return {
        type: 'patch',
        name: d,
        with: active.id,
        text: `shared patch ${d} in progress in ${active.id}`,
      };
  }
  // A hotspot (shared config, lib/hotspots.js) is changed by one task at a time: hotspot_patch is a serial lock.
  for (const h of candidate.hotspot_patch ?? []) {
    for (const k of active.hotspot_patch ?? []) {
      if (fileOverlap(String(h).toLowerCase(), String(k).toLowerCase()))
        return {
          type: 'hotspot',
          name: norm(h),
          with: active.id,
          text: `hotspot ${norm(h)} is being changed by ${ownerText()}`,
        };
    }
  }
  // Read ownership (`reads`): last, so a real ownership conflict is named first. Only in "wait" mode.
  if (readsMode() === 'wait') {
    const r = readsPart(candidate, active, ownerText, opts);
    if (r) return r;
  }
  return null;
}

/** First conflict between a candidate and an active task (as text), or null. `opts` as in conflictPart. */
function conflict(candidate, active, opts = {}) {
  return conflictPart(candidate, active, opts)?.text ?? null;
}

/**
 * The blockers with details: [{ type, text, … }], where `text` is exactly what `blockers` gives. The types:
 * status (proposed, picked or another status), depends_on { id, status } (status null = unknown task),
 * question { sp }, block { code } (an open block that needs action, base.js stuckBlockOf) and conflict
 * { conflict: conflictPart }. (The limits are checked in selectNext.)
 */
function blockerParts(o, tasks, resolved = []) {
  if (o.status === 'proposed')
    return [{ type: 'status', text: `proposed (approve it first: ravenseat approve ${o.id})` }];
  if (o.status === 'picked')
    return [{ type: 'status', text: `picked by ${o.picked_by ?? '?'}` }];
  if (o.status !== 'waiting') return [{ type: 'status', text: `status ${o.status}` }];
  // A task in the batch queue is never started or picked alone; it is packed into a track (queue.mjs batch pack).
  if (isBatched(o)) return [{ type: 'batched', text: BATCHED_BLOCKER }];
  const h = [];
  const perId = perIdFor(tasks);
  const deps = o.depends_on ?? [];
  const crossRepo = deps.length ? require('../crossRepo.js') : null;
  const repoCfg = crossRepo && deps.some((dep) => crossRepo.isRepoDep(dep)) ? cfg() : null;
  for (const dep of deps) {
    // `<repo>:<id>`: a task in another repo's queue (lib/crossRepo.js, XREPO-DEP-1), read only and cached; it waits
    // until that task is done there, and on any doubt (unknown repo, unreadable file, unknown id) with its reason.
    if (crossRepo.isRepoDep(dep)) {
      const b = crossRepo.blockerFromConfig(dep, repoCfg);
      if (b) h.push(b);
      continue;
    }
    const d = perId.get(dep);
    if (!d) h.push({ type: 'depends_on', id: dep, status: null, text: `depends on unknown ${dep}` });
    else if (d.status !== 'done')
      h.push({
        type: 'depends_on',
        id: dep,
        status: d.status,
        text: `waiting on ${dep} (${d.status})`,
      });
  }
  const resolvedSet = new Set(resolved);
  for (const sp of o.waiting_on ?? []) {
    if (!resolvedSet.has(sp)) h.push({ type: 'question', sp, text: `waiting on answer: ${sp}` });
  }
  // An open block that needs action (base.js stuckBlockOf, the board's Blocked column): the task waits for
  // `ravenseat unblock`, so fill, next and "Next up" never offer a task the board shows as Blocked. An owner-question
  // block next to the open question it names adds nothing: the question line already says why.
  const stuck = stuckBlockOf(o);
  if (stuck && !(stuck.code === 'owner-question' && h.some((x) => x.type === 'question')))
    h.push({
      type: 'block',
      code: stuck.code,
      text:
        `blocked: ${stuck.code} since ${stuck.from}${stuck.note ? ` (${stuck.note})` : ''}; ` +
        `ravenseat unblock ${o.id}`,
    });
  // Copy, so a caller that changes a blocker never changes the buffered answer (conflictsWithActive).
  for (const k of conflictsWithActive(o, tasks))
    h.push({ type: 'conflict', conflict: { ...k }, text: k.text });
  return h;
}

/**
 * The conflicts between the candidate and each active task (conflictPart), in the order of the active ones. The board
 * asks blockerParts for the same card from several views (the card, nextUp, the plan basis, the areas, selectNext),
 * and each call walked all the active ones again. Inside withIndex the answer is therefore computed once per candidate
 * and reused (same condition as the rest of the fast index: the queue does not change while fn runs). Outside the
 * index it is computed again.
 */
function conflictsWithActive(o, tasks) {
  const ix = indexFor(tasks);
  if (ix) {
    ix.conflicts ??= new Map();
    const stored = ix.conflicts.get(o);
    if (stored) return stored;
  }
  const out = [];
  for (const a of activeFor(tasks)) {
    const k = conflictPart(o, a);
    if (k) out.push(k);
  }
  if (ix) ix.conflicts.set(o, out);
  return out;
}

/** Why can the task not be started now? Empty list = it can. (The limits are checked in selectNext.) */
function blockers(o, tasks, resolved = []) {
  return blockerParts(o, tasks, resolved).map((h) => h.text);
}

// HOLD-ANSWER-1: whoever asks writes the choices of a merge question, so what a label means is read here and nowhere else.
/** Has the question a choice about merging at all? */
const MERGE_WORD = /^merge\b/i;
/** It says merge now: "Merge it", "Merge now, fix later". With a condition ("Merge after a change", "Merge later") it does not. */
const SAYS_MERGE = /^merge\b(?!(?: it)? later\b)(?!.*\b(?:after|once|until|when|if|unless|not (?:yet|now))\b)/is;
/** Has the question a choice that asks for a change ("Change it", "Fix it first")? */
const CHANGE_CHOICE = /^(?:change|fix)(?: it\b|$)/i;
/** The answer to such a question asks for a change. */
const ASKS_CHANGE = /^(?:change|fix)\b/i;
/** What may stand before the first word of a typed answer: `"Change it"`, `(2)`, `#2`. */
const OPENING = /^[\s"'`“”„‘’«»([{#*]+/;
const LEADING_NUMBER = /^(?:(?:option|choice|number|nr)\.?\s*#?)?(-?\d+)/i;

/** The longest choice that `text` starts with, as whole words, or null. */
function leadingChoice(choices, text) {
  const t = text.toLowerCase();
  const hits = choices.filter((c) => c && t.startsWith(c.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(text.slice(c.length)));
  return hits.sort((x, y) => y.length - x.length)[0] ?? null;
}

/**
 * What an answer says to a question with choices; the first row that fits:
 *   a choice's number or text alone     that choice
 *   a choice's text, then more words    that choice (the longest one that fits)
 *   a number, then more words           that choice ("2. blue", "option 2"); no such choice, or another one named: unreadable
 *   change, fix or merge as first word  the answer itself
 *   anything else                       null: free text
 * @returns {{ choice: string|null, all: string }|null} all: the choice with the words after it; choice null: unreadable
 */
function readAnswer(choices, said) {
  const picked = require('./questions.js').pickChoice({ choices }, said).choice;
  if (picked) return { choice: picked, all: picked };
  const text = said.replace(OPENING, '');
  const label = leadingChoice(choices, text);
  if (label) return { choice: label, all: text };
  const m = LEADING_NUMBER.exec(text);
  if (!m) return ASKS_CHANGE.test(text) || MERGE_WORD.test(text) ? { choice: text, all: text } : null;
  const choice = choices[Number(m[1]) - 1];
  const rest = text.slice(m[0].length);
  const other = leadingChoice(choices, rest.replace(/^[^\p{L}\p{N}]+/u, ''));
  if (!choice || /^(?:[.,/-]\d|\p{L})/u.test(rest) || (other && other !== choice)) return { choice: null, all: said };
  return { choice, all: choice + rest };
}

/**
 * Has a fix round that started after `at` delivered? Its entry or its agent's start is later than `at`, and the received
 * commit `now` is not the one the round started from (`tip`). A round for a fresh context changes nothing the owner asked for.
 */
function fixedSince(o, at, now) {
  return (o.resumed ?? []).some(
    (r) =>
      r?.reason === 'fix' &&
      r.tip !== now &&
      (msOf(r.time) > at || (o.attempts ?? []).some((x) => x && r.round != null && x.round === r.round && msOf(x.started) > at)),
  );
}

/**
 * Why an answered question still holds the merge, or null when the answer lets it through. Free text, and a question
 * with neither choice, let it through. "Change it" holds until a fix round that started after the answer has delivered
 * another commit than the one the answer was given for (`tips`, written by questions.js resolve); any other choice beside
 * a merge choice holds until the owner says merge. What cannot be read holds.
 * @returns {{ why: 'change'|'no'|'unreadable', choice: string|null }|null}
 */
function answerHold(o, sp, queue, tip) {
  // Work from another machine has its own stop (lib/machineHold.js mergeStop), which no new tip ends.
  if (sp === require('../machineHold.js').questionId(o.id)) return null;
  const q = queue?.question?.[sp];
  const choices = (Array.isArray(q?.choices) ? q.choices : []).filter((c) => typeof c === 'string');
  const asksMerge = choices.some((c) => MERGE_WORD.test(c));
  if (q && !asksMerge && !choices.some((c) => CHANGE_CHOICE.test(c))) return null;
  const r = queue?.resolutions?.[sp];
  const said = typeof r?.answer === 'string' ? r.answer.trim().replace(/ \(note: .*\)$/s, '') : '';
  if (!q) return SAYS_MERGE.test(said) ? null : { why: 'unreadable', choice: null };
  if (!said) return { why: 'unreadable', choice: null };
  const read = readAnswer(choices, said);
  if (!read || SAYS_MERGE.test(read.all)) return null;
  if (read.choice == null) return { why: 'unreadable', choice: null };
  // A merge choice held by the words after it is shown with them; an answer in the owner's own words is cut to one line.
  const choice = cutText(SAYS_MERGE.test(read.choice) ? read.all : read.choice, 80).replace(/\s+/g, ' ');
  if (!ASKS_CHANGE.test(read.choice)) return asksMerge ? { why: 'no', choice } : null;
  const asked = r.tips?.[o.id];
  const at = msOf(r.time);
  if (typeof asked !== 'string' || !asked || !Number.isFinite(at)) return { why: 'unreadable', choice };
  const now = require('../batchMerge.js').receivedTip(o);
  return now && now !== asked && tip !== asked && fixedSince(o, at, now) ? null : { why: 'change', choice };
}

/**
 * The owner questions that hold a task from merging now (SEAM-2), each with why: `open` (not answered) or what
 * answerHold says of the answer. `merge_waiting_on` only: a plain `waiting_on` holds a start, never a merge (owner
 * decision 08.12). Takes the queue, not its `resolved` ids: an id does not say what was answered, so ids alone hold.
 * @param {object} o the task @param {{ question?: object, resolved?: string[], resolutions?: object }} queue
 * @param {{ tip?: string|null }} [x] the commit about to be merged, when the caller has it
 * @returns {{ id: string, why: 'open'|'change'|'no'|'unreadable', choice: string|null }[]}
 */
function mergeWaits(o, queue, { tip = null } = {}) {
  const resolved = new Set(Array.isArray(queue) || queue instanceof Set ? queue : (queue?.resolved ?? []));
  const out = [];
  for (const id of new Set(o?.merge_waiting_on ?? [])) {
    const hold = resolved.has(id) ? answerHold(o, id, queue, tip) : { why: 'open', choice: null };
    if (hold) out.push({ id, ...hold });
  }
  return out;
}

/** The ids of mergeWaits. */
function mergeWaitingOn(o, queue, x) {
  return mergeWaits(o, queue, x).map((w) => w.id);
}

/** One of mergeWaits in a list of ids: the id alone while it is open, else with what the answer asks for. */
function mergeWaitName(w) {
  if (w.why === 'open') return w.id;
  if (w.why === 'unreadable') return `${w.id} (its answer, or the commit it was for, cannot be read)`;
  return `${w.id} (answered "${w.choice}"${w.why === 'change' ? ': a fix round first' : ''})`;
}

/** One of mergeWaits as a sentence part with the commands that end it. `queue` gives the number of the merge choice. */
function mergeWaitText(w, o, queue, { cli = 'ravenseat' } = {}) {
  if (w.why === 'open') return `owner question ${w.id} is open (${cli} resolve ${w.id} --answer "<answer>")`;
  const choices = queue?.question?.[w.id]?.choices;
  const n = Array.isArray(choices) ? choices.findIndex((c) => SAYS_MERGE.test(c)) + 1 : 0;
  const yes = `the owner says merge (${cli} resolve ${w.id} ${n ? `--choice ${n}` : '--answer "Merge it"'} --by owner ${require('../ownedFilesAdd.js').OWNER_SAID})`;
  if (w.why === 'unreadable') return `the answer to ${w.id}, or the commit it was given for, cannot be read, so it waits until ${yes}`;
  const said = `the owner answered "${w.choice}" to ${w.id}, so it waits until`;
  if (w.why === 'no') return `${said} ${yes}`;
  return `${said} a fix round has delivered a new commit (${cli} resume ${o.id} --reason fix --answer "<what to change>") or ${yes}`;
}

/** id → task (from the index when it applies; otherwise a new map). */
function perIdFor(tasks) {
  const ix = indexFor(tasks);
  if (!ix) return new Map(tasks.map((x) => [x.id, x]));
  ix.perId ??= new Map(tasks.map((x) => [x.id, x]));
  return ix.perId;
}

/**
 * PARK-RELEASE-1 (owner 14.12, case OWN-2): has this task released its file claims? An active task (in practice one
 * held in review, logic/reviewHold.js) that is parked now: `parked` set and its `to` not passed (the same rule as
 * ranking.js parkedNow, kept here so conflicts.js needs no ranking.js). Its owned_files stay recorded; they only stop
 * blocking other tasks until `ravenseat continue` claims them again (focus.js proceed).
 * PARTIAL-RELEASE-1: an idle merged partial (idlePartial) has released them too, until `resume` claims them again.
 */
function releasedNow(o, now = Date.now()) {
  return parkedRelease(o, now) || idlePartial(o, now);
}

/**
 * The parked half of releasedNow (PARK-RELEASE-1): active, `parked` set and its `to` not passed. AUTO-UNBLOCK-1: a park
 * the queue made itself (lib/autoUnblock.js, by auto-unblock) releases nothing once work on the task resumed
 * (autoParkResumed): an agent on it holds its files even before the pulse lifts the park.
 */
function parkedRelease(o, now = Date.now()) {
  const p = o?.parked;
  if (!p || typeof p !== 'object' || !ACTIVE.has(o.status)) return false;
  const to = p.to ? Date.parse(p.to) : NaN;
  if (Number.isFinite(to) && to <= now) return false;
  return !autoParkResumed(o, now);
}

/** The `parked.by` of a park lib/autoUnblock.js made. */
const AUTO_PARK_BY = 'auto-unblock';
/** The `parked.by` of a park lib/autonomyHold.js rule 2 made (PL-FINDING-162: autoParkResumed knows it too). */
const AUTONOMY_PARK_BY = 'autonomy';

/**
 * AUTO-PARK-2: did the queue make this park itself (lib/autoUnblock.js, or lib/autonomyHold.js rule 2 with its proof
 * key)? Such a park only released the claim of a task that waits with no agent: merge and resume take it back without a
 * hand step (logic/reviewHold.js mergeHeld, resumeClaimRefusal). An owner's park (`ravenseat park`) is not one.
 */
function isAutoPark(o) {
  const p = o?.parked;
  if (!p || typeof p !== 'object') return false;
  return p.by === AUTO_PARK_BY || (p.by === AUTONOMY_PARK_BY && typeof p.key === 'string' && p.key !== '');
}

/**
 * AUTO-UNBLOCK-1: was the task auto-parked (by auto-unblock or, PL-FINDING-162, by autonomy) and then taken up again (a resume or a continued round at or after the park,
 * or a live agent on an attempt reserved at or after the park)? Then the park no longer releases its files, and
 * lib/autoUnblock.js lifts it. Fix round 2: an attempt older than the park that turns live again (its gone mark went)
 * never counts: it would lift the park with no claim check while another task took a released file. Only a resume or a
 * pick (both check the claim first) or continuePlan after the owner's answer (claimConflict) takes the files back.
 */
function autoParkResumed(o, now = Date.now()) {
  const p = o?.parked;
  if (!p || (p.by !== AUTO_PARK_BY && p.by !== AUTONOMY_PARK_BY)) return false;
  const last = Array.isArray(o.resumed) ? o.resumed.at(-1) : null;
  const at = msOf(p.at);
  const resumedAt = msOf(last?.time);
  if (Number.isFinite(at) && Number.isFinite(resumedAt) && resumedAt >= at) return true;
  if (!Number.isFinite(at) || !liveAttempt(o, now)) return false;
  const cur = require('./attempt.js').current(o);
  const reservedAt = msOf(cur?.reserved);
  return Number.isFinite(reservedAt) && reservedAt >= at;
}

/**
 * PARK-MERGE-1B (was HF2-PARK A4 in autoParkResumed): a late start: the current attempt was reserved before the auto
 * park and its agent started at or after it (a reservation that went past its TTL, was parked, then started late). It
 * does NOT take the files back by itself any more: a waiter may have taken a released file meanwhile, and this agent
 * passed no claim check. lib/autoUnblock.js continuePlan checks the claim: free files lift the park, a file another
 * active task holds turns it into parked.reclaim (fill and the pulse claim it again once the holder is done). An attempt
 * that was running before the park (its gone mark went) never counts (fix round 2): its start is older than the park.
 */
function lateStart(o, now = Date.now()) {
  const p = o?.parked;
  if (!p || (p.by !== AUTO_PARK_BY && p.by !== AUTONOMY_PARK_BY)) return false;
  const at = msOf(p.at);
  if (!Number.isFinite(at) || !liveAttempt(o, now)) return false;
  const cur = require('./attempt.js').current(o);
  const startedAt = msOf(cur?.started);
  return cur?.state === 'running' && Number.isFinite(startedAt) && startedAt >= at && !(msOf(cur?.reserved) >= at);
}

/** A time field as ms: an ISO text or a number (report_received is an mtime in ms); NaN when missing or unreadable. */
function msOf(v) {
  if (typeof v === 'number') return v;
  return typeof v === 'string' ? Date.parse(v) : NaN;
}

/** The open block codes an idle merged partial may carry and still release (AUTO-UNBLOCK-1): it waits on the owner. */
const PARTIAL_OWNER_BLOCKS = new Set(['owner-question', 'track-question']);
/** And, when the merge stopped after its commit reached the base (no t_merge yet), the stop of that merge. */
const PARTIAL_STOP_BLOCKS = new Set(['gate-red', 'merge-stopped', 'merge-hold']);

/** A review item that does not hold the files: closed, or a deferred LOW (mark defer, severity L; a follow-up task's). */
const holdsReviewItem = (x) => x?.status === 'open' && !(x.mark === 'defer' && x.severity === 'L' && !x.invalid);

/**
 * PARTIAL-RELEASE-1: is this an idle merged partial? Status review, delivered_partial, merge_commit set, and merged:
 * t_merge newer than its last delivery (delivered, report_received) and its last resumed[].time, or (AUTO-UNBLOCK-1)
 * no t_merge but the merge_commit is in the base branch (mergedInBase: the merge stopped in the gates or a post-gate
 * step after its commit landed) and no resume newer than the last delivery; the current attempt has no live agent
 * (liveAttempt: not running unless stale, not a live reservation); no open review item that holds the files, and no
 * open block other than an owner or track question (plus the merge's own stop when it stopped after its commit).
 * WHY (owner 14.12): a PARTIAL that was merged waits for its continuation, often for hours, and nobody changes its files
 * meanwhile. Holding the claims blocked the queue: SETTINGS-CUT-B held 81 files and blocked SETTINGS-CUT-B2, TOKEN-2 and
 * LOCAL-RISK-1. The merged part is on the base, so another task changing the same files later is the normal case of any
 * merged work. AUTO-UNBLOCK-1 (owner 15.12, "waiting never holds a slot"): deferred LOW review items (they go to a
 * follow-up task), open WIRE items (the orchestrator wires hotspots the task does not own) and an owner or track
 * question no longer hold the files; an open H/M review item or another open block (a conflict, a guard stop) still
 * does, as the orchestrator still works on those files. The continuation (`resume`) claims again: claimConflict first
 * (it refuses on a conflict), and the new resumed entry is newer than the merge, so the rule turns false.
 */
function idlePartial(o, now = Date.now()) {
  if (!o || o.status !== 'review' || o.delivered_partial !== true || !o.merge_commit) return false;
  if (liveAttempt(o, now)) return false;
  if ((Array.isArray(o.review_items) ? o.review_items : []).some(holdsReviewItem)) return false;
  const merged = msOf(o.t_merge);
  const lastResumed = Array.isArray(o.resumed) ? o.resumed.at(-1) : null;
  const block = openBlockOf(o);
  if (Number.isFinite(merged)) {
    for (const t of [msOf(o.delivered), msOf(o.report_received), msOf(lastResumed?.time)])
      if (Number.isFinite(t) && t >= merged) return false;
    return !block || PARTIAL_OWNER_BLOCKS.has(block.code);
  }
  // No t_merge: the merge stopped after merge_commit was written. A resume at or after the last delivery is a new
  // round at work (the merged commit is older than it), so it holds.
  const resumedAt = msOf(lastResumed?.time);
  const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
  if (Number.isFinite(resumedAt) && !(delivered > resumedAt)) return false;
  if (block && !PARTIAL_OWNER_BLOCKS.has(block.code) && !PARTIAL_STOP_BLOCKS.has(block.code)) return false;
  return mergedInBase(o.merge_commit, now) === true;
}

/**
 * AUTO-UNBLOCK-1 item 4: is the attempt's agent gone (a crash, no stop row)? Only the GONE rule decides, never a clock
 * of its own: the pulse (lib/autoUnblock.js markGone, from tracks.mjs findGone = lib/trackActivity.js goneAttempts and
 * logic/attempt.js goneAgent: transcript, time log rows, launched pid and heartbeat, quiet for limits.silentMin, 0 =
 * off; a cloud task and a track waiting in or running its gate never marked) writes `gone: { at, sign }` on the current
 * attempt, and takes it off again once the agent shows life. Pure: a mark on an attempt that has not ended.
 * @param {object|null} x the attempt
 */
function staleRunning(x) {
  if (!x || x.state === 'ended' || !x.gone || typeof x.gone !== 'object') return false;
  return Number.isFinite(msOf(x.gone.at));
}

/**
 * Does the task's current attempt have a live agent? Running or a reservation within its TTL, and not marked gone by
 * the pulse (staleRunning). The one rule idlePartial and idleReview share (AUTO-UNBLOCK-1: before, `state === 'running'`
 * alone held the full claim forever after a crash). Round 4: a kept mark (keptFiles: the agent is alive again, but a
 * file it owns is held elsewhere) is a live agent: such a task is never idle, so never parked or released (idleReview,
 * idlePartial, lib/autoUnblock.js parkable); claimOf gives it every owned file but the kept ones.
 */
function liveAttempt(o, now = Date.now()) {
  const AT = require('./attempt.js');
  const cur = AT.current(o);
  if (staleRunning(cur)) return !!keptFiles(cur);
  if (cur?.state === 'running') return true;
  return cur?.state === 'reserved' && !AT.isExpired(cur, { now, ttlMin: AT.reservationTtlMin(cfg()) });
}

/**
 * LOCK-SHRINK-1 (owner 14.12 and 15.12): the files an active task holds against other tasks. A task in review with no
 * live agent (its current attempt neither running nor a live reservation) holds only the files its branch changes vs
 * the base right now (`git diff --name-only <base>...<branch>`, the merge base, so after a partial merge with nothing
 * left unmerged it holds none; nor when the branch is gone and its merge is in the base, reviewClaim). Every other active
 * task, and a review task whose diff cannot be read, holds its full owned_files (fail closed), with two exceptions: an
 * area past its end time holds none, and a review task with a kept gone mark (keptFiles) holds all but the files that
 * mark names. owned_files itself never changes: it stays the record of what the
 * task may touch (merge guard, drift), and the candidate side of a claim check (start, fill, resume) keeps it.
 * WHY: owned_files is a guess made at the start, often wide (SETTINGS-CUT-B held 81 files); while the task waits in
 * review, fix rounds or merge, the wide guess blocked tasks on files it never touched, and only a person freed them.
 * @returns {string[]}
 */
function claimOf(o, now = Date.now()) {
  const full = o?.owned_files ?? [];
  if (isArea(o) && require('../ownArea.js').areaOver(o, now)) return []; // an area ends by itself at its time
  // AUTO-UNBLOCK-1 round 3: a gone mark kept because another task holds some of its files (lib/autoUnblock.js keptMark,
  // the agent is alive again): every owned file but those, so its other files are never handed away. Round 4: checked
  // first, as such a task is live (liveAttempt), never idle.
  const kept = o?.status === 'review' ? keptFiles(require('./attempt.js').current(o)) : null;
  if (kept) return full.filter((f) => !kept.some((k) => fileOverlap(f, k)));
  if (!idleReview(o, now)) return full;
  return reviewClaim(o, now) ?? full;
}

/** The files a kept gone mark leaves released (`gone.kept`, lib/autoUnblock.js keptMark), or null. */
function keptFiles(x) {
  return staleRunning(x) && Array.isArray(x.gone.kept) && x.gone.kept.length ? x.gone.kept : null;
}

/**
 * CLAIM-SSOT-1: the claim of an idle review task read from its branch, or null when it cannot be read (fail closed: the
 * caller keeps the full list). The branch diff when the branch is there; [] when the branch is gone (deleted after the
 * merge) and the task's merge_commit is in the base branch (git merge-base --is-ancestor); null on any other case (no
 * merge_commit, not in the base, a git error).
 * WHY: SETTINGS-CUT-B's branch was deleted after its merge, the diff read null, and it held all 89 files again.
 */
function reviewClaim(o, now = Date.now()) {
  const st = branchState(o.branch ?? queueBranch(o.id), now);
  if (st.files) return st.files;
  if (st.gone && o.merge_commit && mergedInBase(o.merge_commit, now) === true) return [];
  return null;
}

/** Is the claim smaller than owned_files now (a review task with no agent, its branch diff read, or merged and gone)? */
function claimShrunk(o, now = Date.now()) {
  if (!(o?.owned_files ?? []).length || !idleReview(o, now)) return false;
  return reviewClaim(o, now) != null;
}

/**
 * CLAIM-SSOT-1: the ONE answer to "which files does this task hold against other tasks right now". Every place that
 * asks who owns a file uses it: start, fill, the blockers (conflictPart), add-files and auto-grant (grantDecision,
 * ownedFilesAdd), the merge guard, the write guard and receive (mergeGuard.foreignOwners).
 *   - not active (waiting, done, cancelled ...): []
 *   - released (releasedNow: parked, or an idle merged partial): []
 *   - review with no live agent: claimOf (the branch diff; [] when merged and the branch is gone; full on a git error)
 *   - running, picked, external, a review task with a live agent: the full owned_files
 * shared_patch is not part of it (shared by design; each caller keeps its own shared_patch rule).
 * @param {object} o the task
 * @param {{ now?: number }} [opts]
 * @returns {string[]}
 */
function effectiveClaims(o, { now = Date.now() } = {}) {
  if (!o || !ACTIVE.has(o.status) || releasedNow(o, now)) return [];
  return claimOf(o, now);
}

/**
 * Status review and no live agent: the current attempt is not running (or a stale running one, liveAttempt) and not a
 * live reservation, and no continued
 * round (resume, mode continue: the delivering agent goes on with no new attempt) is newer than the last delivery.
 * CLAIM-SSOT-1: before, a continued round kept the shrunk claim, so a second resume could claim a file the continued
 * agent was about to change.
 */
function idleReview(o, now = Date.now()) {
  if (!o || o.status !== 'review') return false;
  if (liveAttempt(o, now)) return false;
  const last = Array.isArray(o.resumed) ? o.resumed.at(-1) : null;
  if (last?.mode === 'continue') {
    const t = msOf(last.time);
    const delivered = Math.max(...[msOf(o.delivered), msOf(o.report_received)].filter(Number.isFinite), -Infinity);
    if (Number.isFinite(t) && !(delivered > t)) return false;
  }
  return true;
}

/**
 * The branch diff reader: (branch, base, last) -> { key, files } | null. `key` names the two heads (base and branch
 * commit); files is null when the diff cannot be read. `last` is the cached entry for the branch, so a reader can reuse
 * its files while the key is the same. The opt-out RAVENSEAT_CLAIM_SHRINK=off reads nothing (every review task keeps
 * its full claim, the old rule): for a test that needs that rule, or an owner who wants it back. Tests that need a
 * given diff set their own reader (setClaimDiffReader).
 */
const defaultReader = (...args) =>
  String(process.env.RAVENSEAT_CLAIM_SHRINK ?? '').toLowerCase() === 'off' ? null : gitDiffReader(...args);
let diffReader = defaultReader;
/** branch -> { base, key, files, at }: one diff per (base head, branch head) pair. */
const diffCache = new Map();
/** How long a read pair of heads is trusted before the refs are read again (ms). Reading them starts no process. */
const HEADS_TTL_MS = 2_000;
/** How many `git diff` processes the default reader has started (tests: one per head pair). */
let diffRuns = 0;

/**
 * The branch's state vs the base: { files, gone }. files: the changed paths, or null when they cannot be read. gone
 * (CLAIM-SSOT-1): the reader saw the base but no branch ref (deleted after a merge); only a reader that says so sets it,
 * so an error is never read as gone.
 */
function branchState(branch, now = Date.now()) {
  const base = baseBranch();
  const hit = diffCache.get(branch);
  if (hit && hit.base === base && now - hit.at >= 0 && now - hit.at < HEADS_TTL_MS) return { files: hit.files, gone: hit.gone };
  let r = null;
  try {
    r = diffReader(branch, base, hit && hit.base === base ? hit : null);
  } catch {
    r = null; // error-ignored: fail closed, the task keeps its full claim
  }
  const files = Array.isArray(r?.files) ? r.files.map(norm) : null;
  const gone = !files && r?.gone === true;
  diffCache.set(branch, { base, key: r?.key ?? null, files, gone, at: now });
  return { files, gone };
}

/**
 * The merged-in-base reader: (sha, base) -> true | false | null (null: cannot tell, fail closed). Tests set their own
 * (setMergedReader). The opt-out RAVENSEAT_CLAIM_SHRINK=off reads nothing, as for the diff reader.
 */
const defaultMergedReader = (...args) =>
  String(process.env.RAVENSEAT_CLAIM_SHRINK ?? '').toLowerCase() === 'off' ? null : gitMergedReader(...args);
let mergedReader = defaultMergedReader;
/** `${sha} ${base}` -> { value, at }: a true or false answer is kept for HEADS_TTL_MS (a null is asked again). */
const mergedCache = new Map();

/** Is the commit in the base branch? true, false, or null when it cannot be told (CLAIM-SSOT-1). */
function mergedInBase(sha, now = Date.now()) {
  const base = baseBranch();
  const key = `${sha} ${base}`;
  const hit = mergedCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < HEADS_TTL_MS) return hit.value;
  let v = null;
  try {
    v = mergedReader(String(sha), base);
  } catch {
    v = null; // error-ignored: cannot tell, the task keeps its full claim
  }
  const value = v === true || v === false ? v : null;
  if (value != null) mergedCache.set(key, { value, at: now });
  return value;
}

/** How long one git process of the claim readers may run (ms); a slow git is a failure, and the claim stays full. */
const GIT_TIMEOUT_MS = 10_000;

/** The real merged reader: `git merge-base --is-ancestor <sha> <base head>`, exit 0 yes, 1 no, anything else null. */
function gitMergedReader(sha, base) {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return null;
  let root;
  try {
    root = process.env.QUEUE_GIT ?? require('../projectRoot.js').roots().main;
  } catch {
    return null;
  }
  const gitDir = root ? commonGitDir(root) : null;
  const baseHead = gitDir ? headOrFail(gitDir, base) : null;
  if (!baseHead) return null;
  // Only a full sha names one fixed answer, so only that is cached on disk (CLAIM-SSOT-1 review L2).
  const full = /^[0-9a-f]{40,64}$/i.test(sha) ? sha.toLowerCase() : null;
  const disk = full ? diskGet(DISK_MERGED, full, baseHead) : undefined;
  if (typeof disk === 'boolean') return disk;
  const { spawnSync } = require('node:child_process');
  diffRuns++;
  const r = spawnSync('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', sha, baseHead], {
    cwd: root,
    stdio: 'ignore',
    timeout: GIT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  if (r.error) return null;
  const v = r.status === 0 ? true : r.status === 1 ? false : null;
  if (v != null && full) diskPut(DISK_MERGED, full, baseHead, v);
  return v;
}

/** Tests: set the merged-in-base reader (null = the default) and empty its cache. */
function setMergedReader(fn) {
  mergedReader = typeof fn === 'function' ? fn : defaultMergedReader;
  mergedCache.clear();
}

/** A ref name we read: letters, digits, `._/-`, no `..`, not starting with `-` or `/`. */
const SAFE_REF = /^(?![-/])(?!.*\.\.)[A-Za-z0-9._/-]+$/;
/** packed-refs per common git folder: { mtimeMs, refs: Map<ref, sha> }. */
const packedCache = new Map();

/** The common git folder of a work tree (`.git`, or the folder a worktree's `.git` file points to), or null. */
function commonGitDir(root) {
  const fs = require('node:fs');
  const path = require('node:path');
  let dir = path.join(root, '.git');
  try {
    if (fs.statSync(dir).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dir, 'utf8'));
      if (!m) return null;
      dir = path.resolve(root, m[1].trim());
    }
    const common = path.join(dir, 'commondir');
    if (fs.existsSync(common)) dir = path.resolve(dir, fs.readFileSync(common, 'utf8').trim());
    return dir;
  } catch {
    return null;
  }
}

/** The read errors that mean "no such file" (the ref is not there), not a failed read. */
const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/** A ref file that exists but could not be read (EBUSY, EPERM while git rewrites it on Windows): never "not found". */
class RefReadError extends Error {
  constructor(cause) {
    super(`ref read failed: ${cause?.code ?? cause?.message ?? 'unknown'}`);
    this.code = 'REF_READ';
  }
}

/**
 * The commit a branch name points to, read from the ref files (loose, then packed-refs); null when not found (no loose
 * ref, and not in packed-refs or no packed-refs). CLAIM-SSOT-1 review L1: any other read error (EBUSY, EPERM, EACCES)
 * throws RefReadError, so a busy ref is never read as a branch that is gone (the claim stays full).
 */
function headOf(gitDir, name) {
  const fs = require('node:fs');
  const path = require('node:path');
  if (!SAFE_REF.test(String(name))) return null;
  const ref = String(name).startsWith('refs/') ? String(name) : `refs/heads/${name}`;
  try {
    const loose = fs.readFileSync(path.join(gitDir, ...ref.split('/')), 'utf8').trim();
    if (/^[0-9a-f]{40,64}$/.test(loose)) return loose;
    // Review r2 L1: a loose ref that is there but holds no sha (empty while git writes it, or a symbolic
    // "ref: ..." line) is a read we cannot trust, never a missing ref: the claim stays full.
    throw new RefReadError({ code: loose ? 'NOT_A_SHA' : 'EMPTY' });
  } catch (e) {
    if (e instanceof RefReadError) throw e;
    if (!ABSENT_CODES.has(e?.code)) throw new RefReadError(e);
    // not a loose ref; packed-refs below
  }
  try {
    const file = path.join(gitDir, 'packed-refs');
    let mtimeMs;
    try {
      ({ mtimeMs } = fs.statSync(file));
    } catch (e) {
      if (ABSENT_CODES.has(e?.code)) return null;
      throw e;
    }
    let p = packedCache.get(gitDir);
    if (!p || p.mtimeMs !== mtimeMs) {
      const refs = new Map();
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const m = /^([0-9a-f]{40,64}) (\S+)$/.exec(line.trim());
        if (m) refs.set(m[2], m[1]);
      }
      p = { mtimeMs, refs };
      packedCache.set(gitDir, p);
    }
    return p.refs.get(ref) ?? null;
  } catch (e) {
    throw e instanceof RefReadError ? e : new RefReadError(e);
  }
}

/** headOf for the readers: the sha, null when not found, or undefined when the read failed (fail closed). */
function headOrFail(gitDir, name) {
  try {
    return headOf(gitDir, name);
  } catch {
    return undefined; // error-ignored: the caller keeps the full claim
  }
}

/**
 * CLAIM-SSOT-1 review L2: the claim readers' answers on disk, so a new process (the write guard hook runs once per
 * Write or Edit) does not start `git diff` again for the same pair of heads. One JSON file in the queue data folder
 * (claim-cache.json): key -> { v, a, b, at }; keys are `d2 <base sha> <branch sha>` (the diff, read with
 * --no-renames: a list of paths) and `m2 <commit> <base sha>` (merged in base: true or false). Full shas only, so a key
 * names one fixed answer forever; an entry is read only when its a and b match the key and its `at` has passed
 * (diskGet). Kept to the newest DISK_CACHE_MAX keys; written through a temp file and a rename. Every error is ignored:
 * a miss just asks git. The file lives with the queue's own data, which tracks must not write: lib/writeGuard.js
 * PROTECTED (Write and Edit) and gateEvidence.js tamperReason (shell lines) deny it to queue agents (review r2 H1).
 */
const DISK_CACHE_FILE = 'claim-cache.json';
const DISK_CACHE_MAX = 300;
/** file -> { mtimeMs, entries } so one process parses the file once per change. */
const diskMemo = new Map();

function diskCachePath() {
  try {
    const dir = require('../queueConfig.js').dataFolder();
    return dir ? require('node:path').join(dir, DISK_CACHE_FILE) : null;
  } catch {
    return null; // error-ignored: no data folder, no disk cache
  }
}

function diskEntries(file) {
  const fs = require('node:fs');
  try {
    const { mtimeMs } = fs.statSync(file);
    const memo = diskMemo.get(file);
    if (memo && memo.mtimeMs === mtimeMs) return memo.entries;
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = j && typeof j === 'object' && j.entries && typeof j.entries === 'object' ? j.entries : {};
    diskMemo.set(file, { mtimeMs, entries });
    return entries;
  } catch {
    return {}; // error-ignored: no file or unreadable, a miss
  }
}

/**
 * The disk key kinds, versioned (CLAIM-SSOT-1 review r2 M1): `d2` a diff read with --no-renames, `m2` merged in base.
 * Entries under any older kind (`d`, `m`: diffs read with rename detection) are never read.
 */
const DISK_DIFF = 'd2';
const DISK_MERGED = 'm2';

/**
 * The cached value for (kind, a, b), or undefined. Trusted only when the entry names the same two shas it was computed
 * from (a, b) and its `at` is a time that has passed. These checks stop corrupt or stale entries (a half-written file,
 * an entry under the wrong key, a clock that ran ahead); they do not stop forgery: a forger can write matching shas
 * and a past `at`. Forgery is stopped by the guard lines (lib/writeGuard.js PROTECTED, gateEvidence.js tamperReason).
 * A diff value must be a list of strings, a merged value a boolean.
 */
function diskGet(kind, a, b, now = Date.now()) {
  const file = diskCachePath();
  if (!file) return undefined;
  const e = diskEntries(file)[`${kind} ${a} ${b}`];
  if (!e || typeof e !== 'object' || e.a !== a || e.b !== b) return undefined;
  if (typeof e.at !== 'number' || !Number.isFinite(e.at) || e.at > now) return undefined;
  const v = e.v;
  if (kind === DISK_DIFF) return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : undefined;
  return typeof v === 'boolean' ? v : undefined;
}

function diskPut(kind, a, b, v) {
  const file = diskCachePath();
  if (!file) return;
  try {
    const entries = { ...diskEntries(file), [`${kind} ${a} ${b}`]: { v, a, b, at: Date.now() } };
    const keep = Object.entries(entries)
      .sort((a, b) => Number(b[1]?.at ?? 0) - Number(a[1]?.at ?? 0))
      .slice(0, DISK_CACHE_MAX);
    // The store's atomic write (temp file and rename, the temp removed on a failure); no folder is made for it.
    require('../store/fileBackend.js').writeText(file, JSON.stringify({ entries: Object.fromEntries(keep) }), { mkdir: false });
    diskMemo.delete(file);
  } catch {
    // error-ignored: the cache is only a speed-up; the next call asks git again
  }
}

/**
 * The real reader. The two heads are read from the ref files (no process), and `git diff --name-only <base>...<branch>`
 * runs only when the pair differs from the cached one: one git process per (base head, branch head) pair, however often
 * the board or fill asks. A missing branch or base gives null (fail closed) without starting git.
 */
function gitDiffReader(branch, base, last) {
  let root;
  try {
    root = process.env.QUEUE_GIT ?? require('../projectRoot.js').roots().main;
  } catch {
    return null;
  }
  const gitDir = root ? commonGitDir(root) : null;
  if (!gitDir) return null;
  const baseHead = headOrFail(gitDir, base);
  if (!baseHead) return null;
  const branchHead = headOrFail(gitDir, branch);
  // A ref that could not be read (EBUSY, EPERM): an error, the full claim.
  if (branchHead === undefined) return null;
  // CLAIM-SSOT-1: the base is there and the branch is not (a valid name, no ref): gone, not an error.
  if (!branchHead) return SAFE_REF.test(String(branch)) ? { key: null, files: null, gone: true } : null;
  const key = `${baseHead} ${branchHead}`;
  if (last && last.key === key) return { key, files: last.files };
  // CLAIM-SSOT-1 review L2: a new process (the write guard hook) reads the answer from disk before it starts git.
  const disk = diskGet(DISK_DIFF, baseHead, branchHead);
  if (disk) return { key, files: disk };
  const { spawnSync } = require('node:child_process');
  diffRuns++;
  // --no-renames (review r2 M1): a rename a.js -> b.js claims both names, not only the new one.
  const r = spawnSync('git', ['--no-optional-locks', '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '-z', `${baseHead}...${branchHead}`], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 16 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return { key, files: null };
  const files = String(r.stdout ?? '').split('\0').filter(Boolean);
  diskPut(DISK_DIFF, baseHead, branchHead, files);
  return { key, files };
}

/** Tests: set the branch diff reader (null = the default), empty the caches and the diff count. */
function setClaimDiffReader(fn) {
  diffReader = typeof fn === 'function' ? fn : defaultReader;
  diffCache.clear();
  packedCache.clear();
  mergedCache.clear();
  diskMemo.clear(); // the disk cache file stays: a test sees what a new process sees
  diffRuns = 0;
}

/**
 * Tests: how many git processes the default readers started since the last setClaimDiffReader (`git diff` and, since
 * CLAIM-SSOT-1, `git merge-base --is-ancestor`).
 */
function claimDiffRuns() {
  return diffRuns;
}

/** The SHRUNK lines for show and fill: "SHRUNK: <id> holds N of M files" for each review task that holds fewer. */
function shrunkLines(tasks, now = Date.now()) {
  const out = [];
  for (const o of tasks ?? []) {
    if (releasedNow(o, now) || !claimShrunk(o, now)) continue;
    const n = claimOf(o, now).length;
    const m = (o.owned_files ?? []).length;
    // A folder entry owns more than one file, so a claim of the same count is still smaller then.
    if (n >= m && !(o.owned_files ?? []).some((f) => norm(f).endsWith('/'))) continue;
    out.push(`SHRUNK: ${o.id} holds ${n} of ${m} files (its branch diff; resume claims the full list again)`);
  }
  return out;
}

/**
 * The tasks with an active status (ACTIVE) that hold their claims, in queue order (from the index when it applies). A
 * parked one (releasedNow) is left out, so start, fill, next and the blockers never wait on a file it only listed.
 */
function activeFor(tasks) {
  const ix = indexFor(tasks);
  const pick = () => tasks.filter((x) => ACTIVE.has(x.status) && !releasedNow(x));
  if (!ix) return pick();
  ix.active ??= pick();
  return ix.active;
}

/**
 * The tasks that released files now: [{ id, files, why }] in queue order (only the ones with owned_files). `why` is
 * 'parked' (PARK-RELEASE-1) or 'partial' (an idle merged partial, PARTIAL-RELEASE-1); parked wins when both hold.
 */
function releasedList(tasks, now = Date.now()) {
  return (tasks ?? [])
    .filter((o) => releasedNow(o, now) && (o.owned_files ?? []).length)
    .map((o) => ({ id: o.id, files: (o.owned_files ?? []).map(norm), why: parkedRelease(o, now) ? 'parked' : 'partial' }));
}

/**
 * The lines for show and fill when tasks released files (empty when none did): one for the parked ones (`continue`
 * claims them again or waits) and one for the idle merged partials (`resume --reason context` claims them again, or
 * refuses while another task owns one).
 */
function releasedLines(tasks, { cli = 'ravenseat', now = Date.now() } = {}) {
  const list = releasedList(tasks, now);
  const named = (xs) => xs.map((x) => `${x.id} (${x.files.length === 1 ? x.files[0] : `${x.files.length} files`})`).join(', ');
  const parked = list.filter((x) => x.why === 'parked');
  const partial = list.filter((x) => x.why === 'partial');
  const out = [];
  if (parked.length)
    out.push(
      `RELEASED by parked tasks: ${named(parked)}; they block no other task until ${cli} continue <id> claims them ` +
        'again (or waits while another task owns one).',
    );
  if (partial.length)
    out.push(
      `RELEASED by an idle partial merge: ${named(partial)}; merged in part and nothing runs, so they block no other ` +
        `task until ${cli} resume <id> --reason context claims them again (it refuses while another task owns one).`,
    );
  // LOCK-SHRINK-1: review tasks with no agent that hold only their branch diff.
  out.push(...shrunkLines(tasks, now));
  return out;
}

/**
 * The claim check for `continue` (PARK-RELEASE-1): the first conflict between a parked task and an active task that
 * holds its claims (activeFor without the task itself), or null when its files are free. Never steals: the caller keeps
 * the task waiting while this is not null.
 * @returns {ReturnType<typeof conflictPart>}
 */
function claimConflict(o, tasks) {
  for (const a of tasks.filter((x) => x !== o && x.id !== o.id && ACTIVE.has(x.status) && !releasedNow(x))) {
    const k = conflictPart(o, a);
    if (k) return k;
  }
  return null;
}

/**
 * PARK-UNBLOCK-3 item 5: is a conflict (conflictPart, claimConflictParts) hard, so a park may never pass it? Every
 * conflictPart type but a read ownership (`reads`, a wait mode, never a write clash) and a soft file overlap (`soft`):
 * a hard-locked file (migration, protected instruction or hook file, package.json, locks.hard; conflictPart already
 * leaves soft file overlaps out), a shared patch, an owner_db object or a hotspot_patch.
 * @param {{ type?: string }|null} k
 */
function isHardConflict(k) {
  return !!k && k.type !== 'reads' && k.type !== 'soft';
}

/**
 * PARK-UNBLOCK-3 item 5: the ONE split of a claim check into hard and soft (resume of an auto park, `continue`, fill's
 * reclaim and the SOFT LOCK lines share it): `hard` the first hard conflict with an active task that holds its claim
 * (as claimConflict), `soft` the overlaps that never block under locks.mode soft (soft file overlaps, softLockParts,
 * and read ownership), each { type, name, with, text } with text "file X is owned by Y". In mode hard every conflict is
 * hard and `soft` is empty, so the answer equals claimConflict's.
 * WHY: the auto-park shortcuts returned "no conflict" under soft locks before the check ran, so a hard conflict
 * (a migration, owner_db, package.json, a hook file) was passed too.
 * @returns {{ hard: ReturnType<typeof conflictPart>, soft: { type: string, name: string, with: string, text: string }[] }}
 */
function claimConflictParts(o, tasks) {
  let hard = null;
  const soft = [];
  for (const a of (tasks ?? []).filter((x) => x !== o && x.id !== o.id && ACTIVE.has(x.status) && !releasedNow(x))) {
    const k = conflictPart(o, a);
    if (isHardConflict(k)) hard ??= k;
    else if (k) soft.push(k);
    for (const s of softLockParts(o, a)) soft.push({ ...s, text: `file ${s.name} is owned by ${a.id}` });
  }
  return { hard, soft };
}

/**
 * PARTIAL-RELEASE-1, LOCK-SHRINK-1, CLAIM-SSOT-1: the refusal text when `resume` would claim a file another task holds
 * now, or null. A task that released its files (an idle merged partial) or held less than its list (a review task with
 * no agent: its branch diff, or none when merged and its branch is gone) claims its full owned_files again; it never
 * steals one another active task holds. cli/run.mjs calls it before the round files and again inside the locked edit, so
 * two resumes cannot both pass. The text says which of the two releases it was.
 * @returns {string|null}
 */
function resumeClaimRefusal(o, tasks, now = Date.now(), { force = false } = {}) {
  if (!o) return null;
  const partial = idlePartial(o, now);
  // AUTO-UNBLOCK-1 fix round 1: a parked task (by the owner or auto-unblock) released its files too, and a resume
  // before the pulse lifts the park must not take one back from the task that claimed it meanwhile, also when the
  // branch diff cannot be read (claimShrunk false).
  const parked = !!o.parked && (parkedRelease(o, now) || isAutoPark(o));
  // Fix round 2: a task whose running attempt is marked gone held only its diff, or nothing when merged; its resume
  // claims the full list again, also when the diff cannot be read (claimShrunk false).
  const gone = staleRunning(require('./attempt.js').current(o));
  if (!partial && !parked && !gone && !claimShrunk(o, now)) return null;
  // AUTO-PARK-2 item 3: a park the queue made needs no hand step back. Under locks.mode soft the resume goes ahead when
  // another task holds one of its files (autoParkSoftLines names each, the merge order decides); hard keeps the refusal.
  // PARK-UNBLOCK-3 item 5: only a soft overlap is passed; a hard conflict (claimConflictParts) still refuses.
  // FORCE-READS-1: --force (the owner's word) passes a read overlap (forcedReadLines names it); a write clash still refuses.
  const k =
    force || (isAutoPark(o) && locksMode() === 'soft')
      ? claimConflictParts(o, tasks ?? []).hard
      : claimConflict(o, tasks ?? []);
  if (!k) return null;
  const why = partial
    ? 'was an idle partial merge'
    : parked
      ? 'was parked (its files released)'
      : gone
        ? 'was marked gone (its agent stopped, so it held only its branch diff)'
        : 'held only its branch diff (shrunk: in review with no agent)';
  return `${o.id}: cannot resume: ${k.text} (it took the file while ${o.id} ${why}); resume ${o.id} once ${k.with} is done.`;
}

// ---- A forced start or resume passes read overlaps (FORCE-READS-1, owner 17.12) -----------------------------------
// `start --force` and `resume --force` were refused only because another task read a file this one changes (or the
// other way round). A read overlap never changes the other task's files, and the merge guard catches real drift, so with
// --force it becomes one printed line per overlap. An owned-file clash, a shared patch, owner_db or a hotspot_patch still
// stops the forced start exactly as before.

/**
 * The start blockers (as `blockers`), but with `force` the read-overlap conflicts are left out. Every other blocker
 * (status, dependencies, questions, a block, a write clash) stays, so `start` keeps refusing on them.
 * @param {{ force?: boolean }} [opts]
 * @returns {string[]}
 */
function forcedBlockers(o, tasks, resolved = [], { force = false } = {}) {
  const parts = blockerParts(o, tasks, resolved);
  if (!force) return parts.map((h) => h.text);
  return parts.filter((h) => !(h.type === 'conflict' && h.conflict?.type === 'reads')).map((h) => h.text);
}

/**
 * The lines a forced start or resume prints for the read overlaps it went past: one per active task that holds its
 * claim (as claimConflict) and whose first conflict with `o` is a read overlap. [] without `force`, and in reads.mode
 * warn (conflictPart has no reads type then; the READS WARNING lines name them). Display only.
 * @param {{ force?: boolean, now?: number }} [opts]
 * @returns {string[]}
 */
function forcedReadLines(o, tasks, { force = false, now = Date.now() } = {}) {
  if (!force || !o) return [];
  const out = [];
  for (const a of (tasks ?? []).filter((x) => x !== o && x.id !== o.id && ACTIVE.has(x.status) && !releasedNow(x, now))) {
    const k = conflictPart(o, a);
    if (k?.type === 'reads')
      out.push(`READ OVERLAP ${o.id}: ${k.text}; --force went past it (a read overlap never changes ${k.with}'s files; the merge guard catches drift).`);
  }
  return out;
}

/**
 * AUTO-PARK-2 items 3 and 4: the SOFT LOCK lines when a task the queue parked itself (isAutoPark) goes ahead (a merge or
 * a resume) under locks.mode soft while other active tasks hold one of its files: one line per holder (its first
 * conflictPart), or [] in mode hard, for an owner's park, or when its files are free. `what`: the step ("merges",
 * "resumes"). Display only: it never refuses.
 * @param {object} o  @param {object[]} tasks  @param {{ what?: string }} [opts]
 * @returns {string[]}
 */
function autoParkSoftLines(o, tasks, { what = 'goes ahead' } = {}) {
  if (!o || !isAutoPark(o) || locksMode() === 'hard') return [];
  const out = [];
  for (const a of (tasks ?? []).filter((x) => x !== o && x.id !== o.id && ACTIVE.has(x.status) && !releasedNow(x))) {
    // PARK-UNBLOCK-3: a soft file overlap (no conflictPart under soft locks) is named too.
    const s = softLockParts(o, a)[0];
    const k = conflictPart(o, a) ?? (s ? { ...s, text: `file ${s.name} is owned by ${a.id}` } : null);
    if (k)
      out.push(
        `SOFT LOCK ${o.id}: ${k.text}; ${o.id} was parked by ${o.parked.by}, so it ${what} anyway (locks.mode soft) and the merge order decides.`,
      );
  }
  return out;
}

/**
 * AUTO-PARK-2 item 2: the notes for a task that starts on a file a parked task (isAutoPark, its claim released) still
 * changes on its unmerged branch: one line per file, "file X has an unmerged change on queue/<id>; read its diff". Only
 * under locks.mode soft (in hard mode such a park is refused, autoUnblock.js parkGuard). A branch diff that cannot be read
 * gives no note. Display only.
 * @param {object} o the task that starts  @param {object[]} tasks
 * @returns {string[]}
 */
function parkedDiffNotes(o, tasks, now = Date.now()) {
  if (!o || !(o.owned_files ?? []).length || locksMode() === 'hard') return [];
  const out = [];
  for (const x of tasks ?? []) {
    if (!x || x === o || x.id === o.id || x.status !== 'review' || !isAutoPark(x) || !parkedRelease(x, now)) continue;
    const branch = x.branch ?? queueBranch(x.id);
    const changed = reviewClaim(x, now) ?? [];
    for (const f of changed) {
      if (!(o.owned_files ?? []).some((g) => fileOverlap(f, g))) continue;
      out.push(
        `NOTE: file ${norm(f)} has an unmerged change on ${branch} (${x.id} is parked, its claim released); read its diff ` +
          `(git diff <base>...${branch} -- ${norm(f)}) before you change it; the merge order decides.`,
      );
    }
  }
  return out;
}

/** The successors per task: id → the ids that have it in `depends_on` (for successors; build it once for many calls). */
function childrenMap(tasks) {
  const ix = indexFor(tasks);
  if (ix) {
    ix.children ??= buildChildrenMap(tasks);
    return ix.children;
  }
  return buildChildrenMap(tasks);
}

function buildChildrenMap(tasks) {
  const children = new Map();
  for (const o of tasks) {
    for (const d of o.depends_on ?? []) {
      if (!children.has(d)) children.set(d, []);
      children.get(d).push(o.id);
    }
  }
  return children;
}

/**
 * Tasks that wait on this one, directly or indirectly (transitively through `depends_on`), and that still need doing
 * (not done or cancelled). Cycles are tolerated (each task is visited once), and the task itself is never included.
 * The same count as the bonus in the priority (lockUpCount) and "unlocks N" on the board.
 * @param {Map<string, string[]>} [children] childrenMap(tasks), when many tasks are looked up
 * @returns {string[]} the ids in the order they were found
 */
function successors(id, tasks, children) {
  // With the fast index (and the index's own childrenMap) each id is computed only once; the copy protects against the
  // caller sorting or changing the list (unlocksOf on the board sorts it).
  const ix = indexFor(tasks);
  if (ix && (children === undefined || children === childrenMap(tasks))) {
    if (!ix.after.has(id)) ix.after.set(id, computeSuccessors(id, tasks, childrenMap(tasks)));
    return [...ix.after.get(id)];
  }
  return computeSuccessors(id, tasks, children ?? childrenMap(tasks));
}

function computeSuccessors(id, tasks, children) {
  const set = new Set();
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const x = stack.pop();
    if (set.has(x) || x === id) continue;
    set.add(x);
    stack.push(...(children.get(x) ?? []));
  }
  // Only tasks that still need doing count.
  const perId = perIdFor(tasks);
  return [...set].filter((x) => !['done', 'cancelled'].includes(perId.get(x)?.status));
}

/**
 * The open tasks' file ownership as a lookup: exact paths → ids, and the folder entries (ending in "/") as a list.
 * "Open" = not done or cancelled. Built once per index (withIndex), else once per call.
 */
function ownershipIndexFor(tasks) {
  const ix = indexFor(tasks);
  if (ix?.ownership) return ix.ownership;
  const exact = new Map();
  const folders = [];
  for (const x of tasks) {
    if (x.status === 'done' || x.status === 'cancelled') continue;
    for (const f of x.owned_files ?? []) {
      const p = norm(f);
      if (p.endsWith('/')) folders.push({ path: p, id: x.id });
      else {
        if (!exact.has(p)) exact.set(p, []);
        exact.get(p).push(x.id);
      }
    }
  }
  const out = { exact, folders };
  if (ix) ix.ownership = out;
  return out;
}

/**
 * The other open tasks (not done or cancelled) that own a file overlapping this task's owned_files (fileOverlap: exact,
 * or a folder entry either way). They cannot run at the same time as this one; the ranking uses the count to prefer a
 * short task on a contended file (scoreParts). The ids in the order they were found, each once.
 */
function contenders(o, tasks) {
  const own = (o.owned_files ?? []).map(norm);
  if (!own.length) return [];
  const { exact, folders } = ownershipIndexFor(tasks);
  const found = new Set();
  for (const p of own) {
    for (const id of exact.get(p) ?? []) found.add(id);
    for (const g of folders) if (fileOverlap(p, g.path)) found.add(g.id);
    // A folder this task owns overlaps every exact path below it.
    if (p.endsWith('/')) for (const [q, ids] of exact) if (q.startsWith(p)) for (const id of ids) found.add(id);
  }
  found.delete(o.id);
  return [...found];
}

/** How many tasks (directly or indirectly) wait on this one? Gives a bonus for unlocking others. */
function lockUpCount(id, tasks) {
  return successors(id, tasks).length;
}

module.exports = {
  norm,
  isArea,
  readsMode,
  readsPart,
  readsOverlaps,
  DEFAULT_HARD_LOCKS,
  PROTECTED_HARD_FOLDERS,
  isProtectedSource,
  locksMode,
  hardLocks,
  isHardPath,
  overlapLock,
  softLockParts,
  softLockOverlaps,
  softLockLines,
  softConflictFiles,
  dbKey,
  contenders,
  fileOverlap,
  sharedPatchCollides,
  conflictPart,
  conflict,
  blockerParts,
  blockers,
  mergeWaitingOn,
  mergeWaits,
  mergeWaitName,
  mergeWaitText,
  releasedNow,
  idlePartial,
  releasedList,
  releasedLines,
  claimConflict,
  claimConflictParts,
  isHardConflict,
  holdsReviewItem,
  resumeClaimRefusal,
  forcedBlockers,
  forcedReadLines,
  claimOf,
  claimShrunk,
  effectiveClaims,
  idleReview,
  liveAttempt,
  staleRunning,
  autoParkResumed,
  lateStart,
  parkedRelease,
  AUTO_PARK_BY,
  AUTONOMY_PARK_BY,
  isAutoPark,
  autoParkSoftLines,
  parkedDiffNotes,
  shrunkLines,
  setClaimDiffReader,
  setMergedReader,
  claimDiffRuns,
  childrenMap,
  successors,
  lockUpCount,
};
