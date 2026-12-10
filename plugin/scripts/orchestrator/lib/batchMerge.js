// =============================================================
// lib/batchMerge.js: the rules of `ravenseat merge --batch` (BM-2): several review-ready tasks on one staging chain from
// the base head, one gate run, a fast-forward of the base, and on red the culprit isolated so the rest lands.
//
// WHY: with one gate slot, N waiting merges cost N gate runs (each merge gates its own merge commit, and after the first
// one the base has moved, so the next merge cannot reuse the receive gate). One batch costs one run. BM-1's report
// (plans/reports/bm-1-batch-merge.md) measured the case and set the shape; this module follows it:
//   * Eligible (BM-1 section 2 and 3): in review, the receive gate green on the tip, the done command green on it, the
//     review gate and review items clear, no open wiring item, the merge guard clean on the task's OWN diff, not D+, no
//     migration, no merge.hooks step, not a PARTIAL delivery, no secret, no open owner question. Anything else merges
//     solo with `ravenseat merge <id>`, which has the full flow for it (eligibility).
//   * Packing (BM-1 6.4): in the given order, each task's merge is computed on top of the chain so far with
//     `git merge-tree --write-tree` (cumulative, not pairwise) and written as a real merge commit with `git commit-tree`
//     (parents: the chain, the task's received tip; the message of merge-track.mjs, messageFor: subject "Merge branch
//     '<prefix><id>'", what pushBatch, external, undo and doctor read, plus the "Refs: #n" issue trailer). A conflict only in an append-only file (unionFiles,
//     default CHANGELOG.md) is resolved as a union of both sides; any other conflict moves the task to the next batch
//     and the batch goes on. The cap (maxSize, default 5) moves the rest to the next batch too. The chain IS the batch:
//     nothing is merged by hand, and the base is never merged into it (BM-1 6.1: that put a base merge on main's
//     first-parent line and hid a task from undo and pushBatch).
//   * Red (BM-1 3 and 6.5): the gate's own file rerun has already taken out a flake. With the red test files and their
//     command known: the command on the base head first (red there: the base, no task is blamed), then the task whose own
//     diff holds a failing file when exactly one does (checked: red on its prefix, green on the one before), else a binary
//     search over the prefixes (base+T1, base+T1+T2, ...) with only the failing files. Unknown files: the same search
//     with full gate runs (bors). The culprit is dropped, the rest is packed again from the base head and gated once more
//     (K-1). A culprit that cannot be isolated leaves the base untouched.
//
//   * Cost (MB-1, BM-1 section 2): a task whose quick-gate pick is under MIN_SHARE of the test files merges solo, and
//     the plan's verdict weighs sum(share) x Q (quick gate, full pick) against COST_FACTOR x F (full run) from
//     test-runs.jsonl (pickShare, runTimes, batchCost, verdictLine, batchTrigger for the pulse).
//
// Pure apart from the git and gate functions it is handed (git(args, { input, env }) -> { code, out, err }; the gate and
// the file runs are callbacks), so the tests drive it against temporary repos. The I/O (the queue, the lock, the copy
// the gate runs in, the fast-forward, done) is in cli/merge.mjs cmdMergeBatch.
// Used by: cli/merge.mjs. Tested in: lib/__tests__/batchMerge.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The defaults for config().mergeBatch. */
const DEFAULTS = Object.freeze({ maxSize: 5, minSize: 2, unionFiles: ['CHANGELOG.md'], maxRounds: 3 });
const MAX_SIZE_CAP = 6; // BM-1 section 2: the prefix search grows with log2 N; 6 is about 3 file runs

const short = (sha) => String(sha ?? '').slice(0, 12);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** The batch setup from the configuration, with the defaults for missing or invalid values. Pure. */
function setupOf(cfg = {}) {
  const m = cfg && typeof cfg.mergeBatch === 'object' && cfg.mergeBatch ? cfg.mergeBatch : {};
  const union = Array.isArray(m.unionFiles) ? m.unionFiles.filter((f) => typeof f === 'string' && f.trim()) : null;
  return {
    maxSize: isInt(m.maxSize, 2, MAX_SIZE_CAP) ? m.maxSize : DEFAULTS.maxSize,
    minSize: isInt(m.minSize, 2, MAX_SIZE_CAP) ? m.minSize : DEFAULTS.minSize,
    unionFiles: union ?? [...DEFAULTS.unionFiles],
    maxRounds: isInt(m.maxRounds, 1, 5) ? m.maxRounds : DEFAULTS.maxRounds,
  };
}

/** The merge subject, as git writes it for `git merge <prefix><id>` into main/master (merge-track.mjs mergeMessage). */
const subjectFor = (branch, into = 'main') =>
  `Merge branch '${branch}'${['main', 'master'].includes(into) ? '' : ` into ${into}`}`;

/**
 * The whole merge message, as merge-track.mjs writes it (mergeSubject): the subject, plus the local "Refs: #n" trailer
 * for a task linked to a GitHub issue (GH-2, lib/issueLink.js withRefs; issues.refsTrailer false leaves it out). The
 * repo part comes from the stored link and the origin remote, never from issue text. Fail open to the bare subject.
 * @param {{ branch: string, issue?: object|null }} c the task's branch and its stored issue link
 */
function messageFor(c, { into = 'main', originRepo = null, config = {} } = {}) {
  const subject = subjectFor(c.branch, into);
  if (!c?.issue) return subject;
  try {
    return require('./issueLink.js').withRefs(subject, c.issue, { originRepo, config });
  } catch {
    return subject;
  }
}

/**
 * Whether a task may go in a batch, from the facts the CLI gathered. The first reason that holds wins; each one names
 * why the task merges solo instead. Pure.
 * @param {object} o the task
 * @param {{ tip?: string|null, ahead?: number, gate?: 'green'|'red'|'missing'|'off', done?: 'green'|'red'|'missing'|'off',
 *   guardStop?: string|null, foreign?: string[], migration?: string|null, mergeHooks?: boolean, wiringOpen?: number,
 *   reviewStop?: string|null, ownerWaits?: string[], focus?: number, noTest?: boolean, catalogStop?: boolean,
 *   shareStop?: string|null, pick?: number|null }} f  (pick: the share of the test files receive's quick gate picked, MB-1)
 * @returns {{ ok: boolean, reason: string|null }}
 */
function eligibility(o, f = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!o || o.status !== 'review') return no(`status ${o?.status ?? 'unknown'}, not review`);
  if (o.class === 'D+') return no('class D+ always merges solo');
  if (!f.tip) return no('its branch does not exist');
  if (!(f.ahead > 0)) return no('its branch has no commits ahead of the base');
  if (o.delivered_partial) return no('the last delivery was PARTIAL');
  if (o.secret_found) return no('receive found a possible secret');
  if (f.blockCode) return no(`an open block (${f.blockCode})`);
  if (o.migr_block || f.migration) return no(`a migration (${f.migration ?? o.migr_block}) merges solo`);
  if (f.mergeHooks) return no('merge.hooks are set up: each merge runs its hooks, so it merges solo');
  if (f.ownerWaits?.length) return no(`held by owner question(s) ${f.ownerWaits.join(', ')}`);
  if (f.gate === 'red') return no('the quick gates were red on its tip');
  if (f.gate === 'missing') return no('no green gate on its tip (receive it first)');
  if (f.done === 'red') return no('the done command was red on its tip');
  if (f.done === 'missing') return no('the done command has not run green on its tip');
  if (f.guardStop) return no(`the merge guard stops its own diff: ${f.guardStop}`);
  if (f.foreign?.length) return no(`it changes file(s) another active task owns: ${f.foreign.slice(0, 3).join(', ')}`);
  if (f.wiringOpen > 0) return no(`${f.wiringOpen} open wiring item(s) (done waits for them)`);
  if (f.reviewStop) return no(f.reviewStop);
  if (f.focus > 0) return no(`${f.focus} focus marker(s) in its diff`);
  if (f.noTest) return no('a fix without a proven red test');
  if (f.catalogStop) return no('a catalog stop rule');
  if (f.shareStop) return no(f.shareStop);
  if (f.pick != null && f.pick < MIN_SHARE) return no(pickReason(f.pick));
  return { ok: true, reason: null };
}

/**
 * `git merge-tree --write-tree --no-messages -z` output: the tree, then one entry per conflicting stage
 * ("<mode> <oid> <stage>\t<path>"). Pure.
 * @returns {{ tree: string|null, stages: { mode: string, oid: string, stage: number, path: string }[], files: string[] }}
 */
function parseMergeTree(out) {
  const parts = String(out ?? '').split('\0');
  const tree = /^[0-9a-f]{40,64}$/.test((parts[0] ?? '').trim()) ? parts[0].trim() : null;
  const stages = [];
  for (const p of parts.slice(1)) {
    if (!p) break;
    const m = /^(\d{6}) ([0-9a-f]{40,64}) (\d)\t([\s\S]+)$/.exec(p);
    if (m) stages.push({ mode: m[1], oid: m[2], stage: Number(m[3]), path: m[4] });
  }
  return { tree, stages, files: [...new Set(stages.map((s) => s.path))] };
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
/** A path counts as append-only when it is listed, or its file name is listed without a folder. Pure. */
function isUnionFile(p, unionFiles = DEFAULTS.unionFiles) {
  const n = norm(p);
  return (unionFiles ?? []).some((u) => {
    const x = norm(u);
    return x.includes('/') ? n === x : n.split('/').pop() === x;
  });
}

/** A temporary index file, removed afterwards. */
function withTempIndex(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-batch-'));
  try {
    return fn(path.join(dir, 'index'));
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // error-ignored: a temp file the OS clears
    }
  }
}

/**
 * The merge of `tip` onto `head` as a tree, without a working tree: clean, or with every conflict in an append-only
 * file resolved as the union of both sides (git merge-file --union). Any other conflict: { conflict: files }.
 */
function mergeTree(git, head, tip, unionFiles) {
  const r = git(['merge-tree', '--write-tree', '--no-messages', '-z', head, tip]);
  const parsed = parseMergeTree(r.out);
  if (r.code === 0 && parsed.tree) return { tree: parsed.tree, union: [] };
  if (r.code !== 1 || !parsed.tree) return { error: (r.err || r.out || `git merge-tree exit ${r.code}`).trim().split('\n')[0] };
  const hard = parsed.files.filter((f) => !isUnionFile(f, unionFiles));
  if (hard.length) return { conflict: parsed.files };
  const resolved = [];
  for (const file of parsed.files) {
    const at = (n) => parsed.stages.find((s) => s.path === file && s.stage === n) ?? null;
    const ours = at(2);
    const theirs = at(3);
    // A delete on one side is not an append: it waits like any other conflict.
    if (!ours || !theirs) return { conflict: parsed.files };
    const baseOid = at(1)?.oid ?? git(['hash-object', '-w', '--stdin'], { input: '' }).out.trim();
    const m = git(['merge-file', '--union', '--object-id', ours.oid, baseOid, theirs.oid]);
    const blob = m.out.trim();
    if (m.code !== 0 || !/^[0-9a-f]{40,64}$/.test(blob)) return { conflict: parsed.files };
    resolved.push({ file, mode: ours.mode, blob });
  }
  const tree = withTempIndex((index) => {
    const env = { GIT_INDEX_FILE: index };
    if (git(['read-tree', parsed.tree], { env }).code !== 0) return null;
    for (const x of resolved) {
      if (git(['update-index', '--add', '--cacheinfo', `${x.mode},${x.blob},${x.file}`], { env }).code !== 0) return null;
    }
    const w = git(['write-tree'], { env });
    return w.code === 0 ? w.out.trim() : null;
  });
  return tree ? { tree, union: resolved.map((x) => x.file) } : { error: 'the union tree could not be written' };
}

/**
 * Packs the candidates onto `base` in order: each merge on top of the chain so far, as a merge commit. A task that
 * conflicts (outside the append-only files) or comes after the cap waits for the next batch.
 * @param {{ git: Function, base: string, candidates: { id: string, branch: string, tip: string }[], maxSize?: number,
 *   unionFiles?: string[], message?: (c) => string }} x
 * @returns {{ head: string, chain: { id: string, branch: string, tip: string, commit: string, union: string[] }[],
 *   waiting: { id: string, reason: string, files?: string[] }[] }}
 */
function pack({ git, base, candidates, maxSize = DEFAULTS.maxSize, unionFiles = DEFAULTS.unionFiles, into = 'main', message }) {
  let head = base;
  const chain = [];
  const waiting = [];
  for (const c of candidates ?? []) {
    if (chain.length >= maxSize) {
      waiting.push({ id: c.id, reason: `the batch is full (${maxSize})` });
      continue;
    }
    const m = mergeTree(git, head, c.tip, unionFiles);
    if (m.conflict) {
      waiting.push({ id: c.id, reason: `a conflict with the batch so far in ${m.conflict.slice(0, 3).join(', ')}`, files: m.conflict });
      continue;
    }
    if (m.error) {
      waiting.push({ id: c.id, reason: `the trial merge failed: ${m.error}` });
      continue;
    }
    const subject = message ? message(c) : subjectFor(c.branch, into);
    const r = git(['commit-tree', m.tree, '-p', head, '-p', c.tip, '-F', '-'], { input: `${subject}\n` });
    const commit = r.out.trim();
    if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(commit)) {
      waiting.push({ id: c.id, reason: `the merge commit could not be written: ${(r.err || '').trim().split('\n')[0]}` });
      continue;
    }
    chain.push({ ...c, commit, union: m.union });
    head = commit;
  }
  return { head, chain, waiting };
}

/** The commit after the first k merges of the chain (0 = the base). Pure. */
const prefixAt = (base, chain, k) => (k <= 0 ? base : chain[k - 1].commit);

/**
 * The first k in (lo, hi] where red(k) holds, given red(hi) and not red(lo): a binary search. Pure apart from red().
 * red(k) is three-way: true (red), false (green) or null (no verdict: the run did not complete). A null ends the search
 * without an answer (notRun), so a run that did not complete is never read as red or as green.
 * @returns {{ k: number|null, runs: number, notRun?: boolean }}
 */
function firstRed(lo, hi, red) {
  let runs = 0;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    runs++;
    const r = red(mid);
    if (r == null) return { k: null, runs, notRun: true };
    if (r) hi = mid;
    else lo = mid;
  }
  return { k: hi, runs };
}

/** The tasks whose own diff holds one of the failing files. Pure. */
function mapFailing(failing, chain, filesOf) {
  const want = new Set((failing ?? []).map(norm));
  if (!want.size) return [];
  return chain.filter((c) => (filesOf(c) ?? []).some((f) => want.has(norm(f)))).map((c) => c.id);
}

/**
 * The red lines of a gates.mjs --full run: "Red test files (N): a, b." and "Run only them: <cmd> ; <cmd>". Pure.
 * @returns {{ files: string[], complete: boolean, commands: string[] }}
 */
function parseRed(out) {
  const text = String(out ?? '');
  const f = /^Red test files \((\d+)\): (.*?)\.(?: Run only them: (.*))?$/m.exec(text);
  if (!f) return { files: [], complete: false, commands: [] };
  const more = /\(\+\d+ more\)$/.test(f[2]);
  const files = f[2].replace(/ \(\+\d+ more\)$/, '').split(', ').map((s) => s.trim()).filter(Boolean);
  const commands = (f[3] ?? '').split(' ; ').map((s) => s.trim()).filter(Boolean);
  return { files, complete: !more && files.length === Number(f[1]), commands };
}

/**
 * Finds the task that turned the batch red. `filesRed(sha)` runs only the failing files on a commit; null when the
 * files are not known, then `gateRed(sha)` (a full run) is the test. Both are three-way: true (red), false (green), null
 * (no verdict: the run did not complete, the gate queue gave up, a time budget). Never blames on a red base, on a tip
 * where the failing files are green when run alone (a flake the gate's own rerun missed), or on a run without a verdict.
 * @returns {{ id: string|null, index: number, how: string, runs: number, fullRuns: number, notRun?: boolean }}
 */
function findCulprit({ base, chain, failing = [], filesRed = null, gateRed, filesOf = () => [] }) {
  const n = chain.length;
  if (!n) return { id: null, index: -1, how: 'an empty batch', runs: 0, fullRuns: 0 };
  const noVerdict = (where, runs, fullRuns) => ({
    id: null, index: -1, how: `a check on ${where} did not complete (no verdict), so no task is blamed`, runs, fullRuns, notRun: true,
  });
  if (filesRed) {
    let runs = 1;
    const tip = prefixAt(base, chain, n);
    // The red must hold on the batch tip itself before anything is blamed: green there is a flake, not a culprit.
    const atTip = filesRed(tip);
    if (atTip == null) return noVerdict(`the batch tip ${short(tip)}`, runs, 0);
    if (!atTip)
      return {
        id: null, index: -1, how: `the failing files are green on the batch tip ${short(tip)} when run alone: a flake, no task is blamed`,
        runs, fullRuns: 0,
      };
    runs++;
    const atBase = filesRed(base);
    if (atBase == null) return noVerdict(`the base ${short(base)}`, runs, 0);
    if (atBase)
      return { id: null, index: -1, how: `the failing files are red on the base ${short(base)} too: the base, not a task`, runs, fullRuns: 0 };
    if (n === 1) return { id: chain[0].id, index: 0, how: 'the only task in the batch (red on it, green on the base)', runs, fullRuns: 0 };
    const mapped = mapFailing(failing, chain, filesOf);
    if (mapped.length === 1) {
      const i = chain.findIndex((c) => c.id === mapped[0]);
      // Red on the tip (k = n) and green on the base (k = 0) are known already.
      let redAt = true;
      if (i + 1 < n) {
        runs++;
        redAt = filesRed(prefixAt(base, chain, i + 1));
        if (redAt == null) return noVerdict(`the prefix up to ${chain[i].id}`, runs, 0);
      }
      let greenBefore = i === 0;
      if (redAt && !greenBefore) {
        runs++;
        const before = filesRed(prefixAt(base, chain, i));
        if (before == null) return noVerdict(`the prefix before ${chain[i].id}`, runs, 0);
        greenBefore = !before;
      }
      if (redAt && greenBefore) return { id: chain[i].id, index: i, how: 'its own diff holds a failing test file, checked on its prefix', runs, fullRuns: 0 };
    }
    const s = firstRed(0, n, (k) => filesRed(prefixAt(base, chain, k)));
    if (s.notRun) return noVerdict('a prefix of the batch', runs + s.runs, 0);
    return { id: chain[s.k - 1].id, index: s.k - 1, how: 'the first prefix on which the failing files are red', runs: runs + s.runs, fullRuns: 0 };
  }
  if (n === 1) return { id: chain[0].id, index: 0, how: 'the only task in the batch', runs: 0, fullRuns: 0 };
  const s = firstRed(0, n, (k) => gateRed(prefixAt(base, chain, k)));
  if (s.notRun) return noVerdict('a prefix of the batch (full gate)', 0, s.runs);
  return { id: chain[s.k - 1].id, index: s.k - 1, how: 'the first prefix on which the full gate is red', runs: 0, fullRuns: s.runs };
}

/**
 * The whole batch: pack, gate, and on red isolate the culprit and gate the rest again, at most maxRounds gates.
 * @param {{ git: Function, base: string, candidates: object[], setup?: object,
 *   gate: (sha: string) => { ok: boolean, files?: string[], complete?: boolean, commands?: string[] },
 *   filesRun?: (sha: string, commands: string[]) => boolean, filesOf?: (c) => string[], log?: (line: string) => void }} x
 *   filesRun returns true when the files are red on that commit, false when green, null when the run gave no verdict.
 *   message(c) is the merge message for a task (messageFor; default the bare subject).
 * @returns {{ landed: object[], tip: string|null, waiting: object[], culprits: object[], gateRuns: number, fileRuns: number,
 *   stop: string|null }}
 */
function runBatch({ git, base, into = 'main', candidates, setup = setupOf({}), gate, filesRun = null, filesOf = () => [], log = () => {}, message }) {
  let pool = [...(candidates ?? [])];
  const culprits = [];
  let waiting = [];
  let gateRuns = 0;
  let fileRuns = 0;
  for (let round = 1; round <= setup.maxRounds; round++) {
    const packed = pack({ git, base, candidates: pool, maxSize: setup.maxSize, unionFiles: setup.unionFiles, into, message });
    // The tasks that wait for the next batch: those of this packing (a culprit's absence can free a conflict).
    waiting = packed.waiting;
    const ids = packed.chain.map((c) => c.id);
    if (!packed.chain.length)
      return { landed: [], tip: null, waiting, culprits, gateRuns, fileRuns, stop: 'nothing left to merge in this batch' };
    for (const c of packed.chain) if (c.union.length) log(`UNION ${c.id}: ${c.union.join(', ')} merged as the union of both sides (append-only)`);
    log(`BATCH ${ids.join(' ')} on ${short(base)}: tip ${short(packed.head)}, one gate run (round ${round})`);
    const g = gate(packed.head);
    gateRuns++;
    if (g.ok) return { landed: packed.chain, tip: packed.head, waiting, culprits, gateRuns, fileRuns, stop: null };
    // Not run (the gate queue gave up, a time budget with nothing red): no verdict either way, so nothing lands or is blamed.
    if (g.notRun)
      return {
        landed: [], tip: null, culprits, gateRuns, fileRuns,
        waiting: [...packed.chain.map((x) => ({ id: x.id, reason: 'the batch gate did not complete' })), ...waiting],
        stop: `the gate did not complete: ${g.notRun}`,
      };
    const known = filesRun && g.files?.length && g.commands?.length;
    log(
      `RED batch tip ${short(packed.head)}${known ? `: ${g.files.length} red test file(s) after the gate's own rerun; ` +
        'searching with only those' : ': the red files are not known; searching with full gate runs'}`,
    );
    const c = findCulprit({
      base,
      chain: packed.chain,
      failing: g.files ?? [],
      filesRed: known ? (sha) => filesRun(sha, g.commands) : null,
      // Three-way: a full run that did not complete (gates.mjs exit 3 or 4) is no verdict, never red.
      gateRed: (sha) => {
        const r = gate(sha);
        return r.ok ? false : r.notRun ? null : true;
      },
      filesOf,
    });
    fileRuns += c.runs;
    gateRuns += c.fullRuns;
    if (!c.id) {
      const why = c.notRun ? 'the culprit search did not complete' : 'the batch was red';
      return { landed: [], tip: null, waiting: [...packed.chain.map((x) => ({ id: x.id, reason: why })), ...waiting], culprits, gateRuns, fileRuns, stop: c.how };
    }
    log(`CULPRIT ${c.id}: ${c.how}`);
    culprits.push({ id: c.id, how: c.how, files: g.files ?? [], commands: g.commands ?? [], tip: packed.chain[c.index].tip });
    pool = pool.filter((x) => x.id !== c.id);
  }
  return {
    landed: [], tip: null, culprits, gateRuns, fileRuns,
    waiting: [...pool.map((x) => ({ id: x.id, reason: 'the batch was still red' })), ...waiting],
    stop: `still red after ${setup.maxRounds} gate round(s)`,
  };
}

// ---- The cost verdict (MB-1, BM-1 section 2) ---------------------------------------------------------------------------
//
// A batch replaces N quick gates on the tips (each runs its own test pick, share s of the suite, at Q for a full pick)
// with one full gate on the chain (F). It pays when sum(s) x Q >= COST_FACTOR x F; the factor leaves room for the culprit
// search a red batch costs. A task whose own pick is under MIN_SHARE is cheaper solo in any case. The shares come from
// receive's quick-gate log on the task (pickShare), Q and F from the local test run log test-runs.jsonl (runTimes).

/** Under this share of the test files a task's quick gate is cheaper than its part of a full batch gate. */
const MIN_SHARE = 0.2;
/** The batch pays when the solo quick gates cost at least this many full runs. */
const COST_FACTOR = 1.5;
/** Q and F are the median of at most this many newest rows. */
const RUN_ROWS = 5;

const pct = (s) => `${Math.round(s * 100)} %`;
const mins = (sec) => `${(sec / 60).toFixed(1)} min`;
const pickReason = (s) => `its test pick is ${pct(s)} of the test files, under ${pct(MIN_SHARE)}: a solo quick gate is cheaper`;

// The same lines cli/merge/receiveChecks.mjs reads (WIDE_LINE, PICK_LINE): scripts/test-changed.mjs prints
// `test:changed: FULL: <why>` or `test:changed: <n> of <total> test files (...)`.
const WIDE_PICK = /^(?:[\w.-]+:\s*)*FULL\b/;
const SOME_PICK = /^(?:[\w.-]+:\s*)*(\d+) of (\d+) test files\b/;

/**
 * The share of the test files a quick gate picked, from its log: a FULL line is 1, `<n> of <total> test files` is
 * n/total; the last pick line wins (a rerun prints its own). null when the log has no pick line. Pure.
 */
function pickShare(text) {
  let share = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (WIDE_PICK.test(line)) share = 1;
    else {
      const m = SOME_PICK.exec(line);
      if (m && Number(m[2]) > 0) share = Math.min(1, Number(m[1]) / Number(m[2]));
    }
  }
  return share;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Q and F in seconds from test-runs.jsonl rows (oldest first, as the log appends): Q = the median run_s of the newest
 * RUN_ROWS quick gate runs with a full pick (via test:changed, gate true, mode full, not a --list); F = the median of the
 * newest RUN_ROWS whole-suite runs (via vitest, mode full). null when there is no such row. Pure.
 */
function runTimes(rows) {
  const ok = (r) => r && typeof r === 'object' && Number.isFinite(r.run_s) && r.run_s > 0 && r.mode === 'full';
  const newest = (pred) => median((rows ?? []).filter((r) => ok(r) && pred(r)).slice(-RUN_ROWS).map((r) => r.run_s));
  return {
    Q: newest((r) => r.via === 'test:changed' && r.gate === true && !r.list),
    F: newest((r) => r.via === 'vitest'),
  };
}

/**
 * The cost rule for a chain: sum(share) x Q against COST_FACTOR x F. A share that is not known counts as a full pick (1).
 * pays: true, false, or null when Q or F is not known (the rule is not checked then). Pure.
 * @param {{ shares: (number|null)[], Q: number|null, F: number|null }} x
 */
function batchCost({ shares, Q, F }) {
  const sum = (shares ?? []).reduce((t, s) => t + (s == null ? 1 : s), 0);
  if (!(Q > 0) || !(F > 0)) return { sum, solo: null, batch: null, pays: null, text: 'no quick or full run times in test-runs.jsonl: the cost rule was not checked' };
  const solo = sum * Q;
  const batch = COST_FACTOR * F;
  const pays = solo >= batch;
  return {
    sum, solo, batch, pays,
    text: `picks ${sum.toFixed(2)} x quick ${mins(Q)} = ${mins(solo)} ${pays ? '>=' : '<'} ${COST_FACTOR} x full ${mins(F)} = ${mins(batch)}`,
  };
}

/**
 * The one verdict line of a plan: `BATCH <ids> (<why>)` or `SOLO <ids> (<why>)`. SOLO when the chain is under minSize or
 * the cost rule says the solo quick gates are cheaper; BATCH otherwise (also when the rule could not be checked). Pure.
 */
function verdictLine({ ids, cost, minSize = DEFAULTS.minSize }) {
  const list = (ids ?? []).join(' ') || '(none)';
  if ((ids ?? []).length < minSize) return `SOLO ${list} (a batch needs ${minSize} in the chain)`;
  if (cost?.pays === false) return `SOLO ${list} (${cost.text}: solo quick gates are cheaper)`;
  if (cost?.pays === true) return `BATCH ${list} (${cost.text})`;
  return `BATCH ${list} (one gate run for ${ids.length}; ${cost?.text ?? 'the cost rule was not checked'})`;
}

/**
 * The pulse trigger (BM-1 section 2): eligible >= 3, or >= 2 with the review column at maxReview, and the cost rule
 * holds (not just unknown). Pure.
 */
function batchTrigger({ eligible, review, maxReview, cost }) {
  const enough = eligible >= 3 || (eligible >= 2 && maxReview != null && review >= maxReview);
  return Boolean(enough && cost?.pays === true);
}

module.exports = {
  MIN_SHARE,
  COST_FACTOR,
  pickShare,
  runTimes,
  batchCost,
  verdictLine,
  batchTrigger,
  DEFAULTS,
  MAX_SIZE_CAP,
  setupOf,
  subjectFor,
  messageFor,
  eligibility,
  parseMergeTree,
  isUnionFile,
  mergeTree,
  pack,
  prefixAt,
  firstRed,
  mapFailing,
  parseRed,
  findCulprit,
  runBatch,
};
