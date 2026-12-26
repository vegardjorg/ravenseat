// =============================================================
// cli/catalog.mjs: `ravenseat catalog`, the project catalog in docs/queue/catalog/ (lib/catalog.js, bolk B3 of the
// scope drift plan, plans/scope-drift-dry-katalog-2026-11-15.md).
//
//   ravenseat catalog init                        creates stack.md (with the generated block from the manifests),
//                                                 reuse.md and decisions/README.md where they are missing; never over
//                                                 a file that is there, except the generated block in stack.md
//   ravenseat catalog show [<D-id>] [--json]      the prefer lines, the reuse rows and the design choices with the
//                                                 status that counts; with an id that choice in full and the plan
//                                                 entries that link to it
//   ravenseat catalog check [--json]              the checks of lib/catalog.js checkCatalog; exit 1 on an error, 0 on
//                                                 warnings only, 0 without a catalog. Read only, so a project can run
//                                                 it as a gate when it wants to (it is none by default)
//   ravenseat catalog accept <D-id> --by owner    the owner accepts a design choice: status accepted in the file and
//                                                 the owner's record in <dataFolder>/catalog-accepted.json
//   ravenseat catalog propose --title --invariant --paths|--applies [--kind] [--except] [--supersedes] [--plan] [--why] [--json]
//                                                 writes the next free D-id as status proposed into the main tree's
//                                                 decisions/ and runs check on it (roadmap 0z Z-B); refused from a track.
//                                                 --kind design|stack|dependency and --except (roadmap 0å KD-0);
//                                                 with --kind stack: --uses job:tool, --alternatives, --stack (KD-2);
//                                                 --applies class:D,label:visual: the task categories it reaches (KD-6);
//                                                 with --kind dependency: --accepts <ids> --review-by YYYY-MM-DD, a
//                                                 risk acceptance for the dependency audit (KD-4), --paths optional
//   ravenseat catalog propose --not-building --title [--why] [--keywords] [--revisit] [--source]
//                                                 the same for a "Not building" entry (roadmap 0f, lib/notBuilding.js):
//                                                 kind not-building, no invariant or paths; its accept writes status
//                                                 not-building
//   ravenseat catalog find <word...> [--json]     searches the code index (exports and @shared blocks), the reuse
//                                                 rows, the design choices and the prefer lines; at most 10 short lines
//   ravenseat catalog zones [--write] [--json]    the starter scan's sensitive zone candidates (PG-5, lib/zoneScan.js):
//                                                 printed only; --write writes each as a proposed zone in the main
//                                                 tree's decisions/ (refused from a track). Nothing counts until the
//                                                 owner accepts one
//   ravenseat catalog deps --audit [--dry] [--yes] [--anyway] [--json]   the dependency audit against OSV.dev (KD-4,
//                                                 cli/depsAudit.mjs): --dry shows what would be sent and sends nothing
//   ravenseat catalog index [--json]              builds or refreshes the code index (lib/catalogIndex.js, bolk B5) in
//                                                 <dataFolder>/catalog-index.json and names a @shared tag that is not on
//                                                 an export
//
// find and index read the tree the command runs in, like show and check; the cache is keyed by blob sha, so a track's
// tree and the main tree share it without mixing up. find builds the index on request whatever catalog.index says
// (that setting is about the automatic parts: receive, the missions and V1b).
//
// The owner lock: accept needs --by owner (or theBoard) and is refused from inside a track worktree whatever --by says,
// as `ravenseat surface accept` and `ravenseat owner-log accept` are. init and accept write the MAIN tree's catalog and
// are refused from a track too; the push guard lets a queue agent run only `catalog show` and `catalog check`
// (lib/pushGuard.js AGENT_QUEUE_COMMANDS), and the write guard keeps it off the record file (lib/writeGuard.js).
// show and check read the tree the command runs in, so a track sees its own branch's catalog.
//
// Used by: queue.mjs. Tested in: __tests__/catalogFlow.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { a, CLI, CONFIG, die, edit, FILE, FOLDER, LM, MAIN_TREE, queueBranchId, read, readPlans, require, ROOT } from './context.mjs';
import { addTask, ensureProject } from './kickstart.mjs';
import { trackBranchHere } from './settings.mjs';

const { OWNER_SAID } = require('./lib/ownedFilesAdd.js');
const C = () => require('./lib/catalog.js');
const CC = () => require('./lib/catalogChecks.js');
const CI = () => require('./lib/catalogIndex.js');
const K = () => require('./lib/kickstart.js');
const MF = () => require('./lib/manifests.js');
const CD = () => require('./lib/catalogDeps.js');
const NB = () => require('./lib/notBuilding.js');
const RP = () => require('./lib/reviewPacks.js');

const USAGE = `${CLI} catalog init | show [<D-id>] [--json] | check [--json] | accept <D-id> --by owner | propose (--title "..." --invariant "..." --paths "<glob>" | --from-answer <question>) [--kind design|stack|dependency] [--except "<glob>"] [--applies class:D,label:visual] [--uses <job>:<tool>] [--alternatives a,b] [--stack a,b] [--supersedes <D-id>] [--plan <PL-id>] [--why "..."] [--json] | propose --not-building --title "..." [--why "..."] [--keywords a,b] [--revisit "..."] [--source "..."] | find <word...> [--json] | index [--json] | zones [--write] [--json] | deps --audit [--dry] [--yes] [--anyway] [--json]`;
const json = a.includes('--json');

/** The catalog folder in a tree (the main tree for a write, the current one for a read). */
export const catalogDir = (root) => C().dirIn(root);
/** The main tree's catalog folder relative to it, in / form: docs/queue/catalog, or .ravenseat/queue/catalog (IN-5). */
const catalogRel = () => path.relative(MAIN_TREE, catalogDir(MAIN_TREE)).split(path.sep).join('/');

/**
 * The tree whose catalog a READ uses: the main tree when asked for the tree we run in (IN-5 item 3, IN-3 owner
 * question 4). A git-ignored docs/queue/catalog/ is not in a track's worktree, so catalog check and show said "No
 * catalog" there; a track cannot change the catalog anyway (protected path), so main is the truth. The CODE that is
 * checked stays the tree's own (trackedFiles, treeFs). An explicit other root (a test) is read as given.
 */
export const catalogHome = (root) => (root === ROOT ? MAIN_TREE : root);

// The storage layer (lib/store/, LAGRING-1a): the 'ledger' family (catalog-accepted.json, backup prev, onCorrupt empty)
// and the D id scheme. propose reserves its id with store.nextId and accept writes under the store lock, so two at once
// never share an id or lose a record.
const ST = () => require('./lib/store/index.js');
const storeAt = (folder = FOLDER) => ST().openStore({ folder, tree: MAIN_TREE, journalRecover: CONFIG.store?.journalRecover });

/** The owner's record of the accepted design choices; a missing or broken file reads as empty. */
export function readLedger(folder = FOLDER) {
  try {
    // C.parseLedger keeps only well-formed records, and reads anything broken as empty: nothing is confirmed, never
    // everything (the family's onCorrupt 'empty').
    return C().parseLedger(fs.readFileSync(storeAt(folder).path('ledger'), 'utf8'));
  } catch {
    return C().emptyLedger();
  }
}

/** The ledger from its text inside a transaction: missing or broken reads as empty, as readLedger does. */
function ledgerOf(text) {
  try {
    return text == null ? C().emptyLedger() : C().parseLedger(text);
  } catch {
    return C().emptyLedger();
  }
}

/** The tracked paths of a tree, or null when git cannot list them (the path checks are then skipped). */
export function trackedFiles(root) {
  try {
    const out = execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', 'ls-files', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** The plan register's ids, or null when it cannot be read (the plan links are then not checked). */
function planIds() {
  try {
    return new Set(readPlans().entries.map((p) => p.id));
  } catch {
    return null;
  }
}

/** Read-only file access in a tree, the shape the scans take. */
function treeFs(root) {
  const at = (f) => path.join(root, ...String(f).split('/').filter(Boolean));
  return {
    exists: (f) => fs.existsSync(at(f)),
    read: (f) => {
      try {
        return fs.readFileSync(at(f), 'utf8');
      } catch {
        return null;
      }
    },
    list: (d) => {
      try {
        return fs.readdirSync(at(d || '.'));
      } catch {
        return [];
      }
    },
  };
}

/** The generated block of stack.md as init would write it now, from the manifests in `root`. */
export function freshStackBlock(root) {
  const t = treeFs(root);
  const { stacks, checks } = K().detectChecks({ exists: t.exists, read: t.read });
  let packs = [];
  try {
    packs = RP().detectStacks(t).packs;
  } catch {
    packs = []; // error-ignored: the block names no framework rather than a wrong one
  }
  return C().stackBlock({ stacks, packs, checks, jobs: C().jobsOf(rootManifests(t)) });
}

/**
 * The manifests at a tree's root, with their text: package.json, requirements*.txt, pyproject.toml, Cargo.toml and
 * go.mod (lib/manifests.js reads them all since roadmap 0å KD-3).
 */
function rootManifests(t) {
  return [...MF().MANIFEST_NAMES, ...t.list('').filter((n) => /^requirements[\w.-]*\.txt$/i.test(n))]
    .filter((f) => t.exists(f))
    .map((f) => ({ path: f, text: t.read(f) }));
}

/** The ids of the design choices in a tree's catalog (for the plan link warning), or null without a catalog. */
export function decisionIds(root = ROOT) {
  const cat = C().readCatalog(catalogDir(catalogHome(root)));
  if (!cat.exists) return null;
  return new Set(cat.decisions.map((d) => d.decision?.id).filter(Boolean));
}

/**
 * The values the queue knows per applies dimension (roadmap 0å KD-6, lib/catalog.js knownValues): the tasks, the
 * archive and the project list. null when there is no queue, so the applies values are then not checked.
 */
function knownApplies() {
  try {
    if (!fs.existsSync(FILE)) return null;
    let archived = [];
    try {
      archived = require('./lib/queueArchive.js').load(FOLDER).tasks ?? [];
    } catch {
      archived = []; // error-ignored: the live tasks and the project list still count
    }
    // Read here, not with read(): a broken queue.json must not stop catalog check.
    return C().knownValues(JSON.parse(fs.readFileSync(FILE, 'utf8')), archived);
  } catch {
    return null;
  }
}

/** Everything check says about a tree's catalog. */
export function checkTree(root = ROOT) {
  const cat = C().readCatalog(catalogDir(catalogHome(root)));
  const r = C().checkCatalog(cat, {
    known: cat.exists && cat.decisions.some((x) => x.decision?.applies) ? knownApplies() : null,
    files: trackedFiles(root),
    readFile: treeFs(root).read,
    ledger: readLedger(),
    planIds: planIds(),
    stackBlock: cat.stack?.block != null ? freshStackBlock(root) : null,
    ravenseat: CLI,
  });
  return { cat, ...r };
}

/** Refuses a write from inside a track worktree, whatever --by says. */
export function notFromTrack(what) {
  const track = trackBranchHere() ?? queueBranchId();
  if (track) die(`${CLI} catalog ${what} cannot be run from inside a track worktree (${track}): the catalog is the owner's. Ask the owner (ravenseat question).`);
}

function init() {
  notFromTrack('init');
  const dir = catalogDir(MAIN_TREE);
  const block = freshStackBlock(MAIN_TREE);
  const done = [];
  const kept = [];
  const put = (name, content) => {
    const f = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  };
  const stackFile = path.join(dir, 'stack.md');
  const existing = fs.existsSync(stackFile) ? fs.readFileSync(stackFile, 'utf8') : null;
  // The Dependencies rows proposed from local metadata only (roadmap 0å KD-3, lib/catalogDeps.js proposals): the
  // packages the tracked code imports, with the docs from node_modules, the venv, docs.rs or pkg.go.dev. A new stack.md
  // gets them as its table; an existing one is the owner's, so they are only printed.
  let proposed = [];
  try {
    proposed = CD().proposals({ files: trackedFiles(MAIN_TREE) ?? [], io: treeFs(MAIN_TREE) });
  } catch {
    proposed = []; // error-ignored: no proposals rather than a failed init
  }
  let stack = C().stackWithBlock(existing, block);
  if (existing == null && stack != null) stack = `${stack.replace(/\n*$/, '\n')}\n${CD().tableText(proposed).join('\n')}`;
  if (stack == null) kept.push('stack.md (no generated block in it, so it is left as it is)');
  else if (stack === existing) kept.push('stack.md (the generated block is up to date)');
  else {
    put('stack.md', stack);
    done.push(existing == null ? `stack.md${proposed.length ? ` (with ${proposed.length} proposed Dependencies rows)` : ''}` : 'stack.md (the generated block refreshed)');
  }
  const inTable = new Set((existing == null ? [] : C().parseStack(existing).deps).map((r) => r.package.toLowerCase()));
  const more = existing == null ? [] : proposed.filter((r) => !inTable.has(r.package.toLowerCase()));
  for (const [name, content] of [['reuse.md', C().REUSE_TEMPLATE], ['decisions/README.md', C().DECISIONS_README]]) {
    if (fs.existsSync(path.join(dir, ...name.split('/')))) kept.push(name);
    else {
      put(name, content);
      done.push(name);
    }
  }
  // A first design entry from the token file (roadmap 0å KD-1, lib/catalog.js designDraft): only on the first init (the
  // decisions/ format note was just written) and only when no design entry exists, so a draft the owner deleted is not
  // written again. Always proposed; check runs on it, so a rule that already hits the tree is named right away.
  let draft = null;
  if (done.includes('decisions/README.md')) {
    const cat = C().readCatalog(dir);
    const hasDesign = cat.decisions.some((x) => x.decision?.kind === 'design');
    const d = hasDesign ? null : C().designDraft({ files: trackedFiles(MAIN_TREE) ?? [], readFile: treeFs(MAIN_TREE).read });
    if (d) {
      try {
        draft = writeProposal(d);
        done.push(`${draft.file.slice(catalogRel().length + 1)} (a proposed design entry from ${d.source[0]})`);
      } catch (e) {
        kept.push(`no design draft (${e.message})`);
      }
    }
  }
  const rel = path.relative(MAIN_TREE, dir).replace(/\\/g, '/');
  if (done.length) console.log(`Wrote in ${rel}/: ${done.join(', ')}.`);
  for (const w of draft?.warnings ?? []) console.log(`  WARN ${w}`);
  for (const k of kept) console.log(`  kept ${k}`);
  if (more.length) {
    console.log(`Rows you could add under ## Dependencies in stack.md (from local metadata; init does not change your text):`);
    for (const l of CD().tableText(more.slice(0, 10)).slice(4, -1)) console.log(`  ${l}`);
  }
  console.log(
    `Next: write what to prefer per job in stack.md, the building blocks in reuse.md, and a design choice per file in ` +
      `decisions/. The folder is a protected path: commit it yourself. ${CLI} catalog check checks it.`,
  );
  // PG-5: one hint line when the starter scan sees zone candidates. Only a line: nothing is written for them here.
  try {
    const zc = zoneCandidatesIn(MAIN_TREE);
    if (zc.length)
      console.log(
        `${zc.length} sensitive zone candidate(s) (${zc.map((c) => c.title).join(', ')}): ${CLI} catalog zones shows ` +
          'them. None is added until you write and accept it.',
      );
  } catch {
    // error-ignored: the hint is optional; init is done
  }
}

/** One row of the overview: id, the status that counts, title. */
const row = (d, ledger) => `  ${String(d.id).padEnd(7)} ${String(C().effectiveStatus(d, ledger) ?? '?').padEnd(11)} ${d.title ?? ''}`;

function show() {
  const id = a.slice(2).find((x) => !x.startsWith('--')) ?? null;
  const cat = C().readCatalog(catalogDir(catalogHome(ROOT)));
  const ledger = readLedger();
  const ds = cat.decisions.map((x) => x.decision).filter(Boolean);
  if (id) {
    const d = ds.find((x) => x.id === id);
    if (!d) die(`${id} is not in ${C().DIR}/decisions (${CLI} catalog show lists them).`);
    let linked = [];
    try {
      linked = readPlans().entries.filter((p) => (p.decisions ?? []).includes(id)).map((p) => p.id);
    } catch {
      linked = []; // error-ignored: no register, no links
    }
    const status = C().effectiveStatus(d, ledger);
    if (json) {
      console.log(JSON.stringify({ ok: true, decision: { ...d, status_counts: status }, linked_from: linked }, null, 2));
      return;
    }
    console.log(`${d.id}: ${d.title ?? ''}  (${d.file})`);
    console.log(`status: ${status}${status !== d.status ? ` (the file says ${d.status})` : ''}${d.accepted ? `, accepted ${d.accepted} by ${d.accepted_by ?? '?'}` : ''}`);
    if (C().isNotBuilding(d)) {
      // A "Not building" entry (roadmap 0f): what a new proposal is matched against and when to look again.
      console.log('kind: not building (it binds no code; a new proposal with a keyword gets an INFO line)');
      console.log(`keywords: ${d.keywords.join(', ') || '(none)'}`);
      console.log(`revisit: ${d.revisit ?? '(not said)'}`);
      if (d.source) console.log(`source: ${d.source}`);
    } else {
      console.log(`kind: ${d.kind}`);
      console.log(`invariant: ${d.invariant ?? '(none)'}`);
      console.log(`paths: ${d.paths.join(', ')}`);
      if (d.except.length) console.log(`except: ${d.except.join(', ')}`);
      // The task categories it reaches besides its paths (KD-6), as written and in plain words.
      if (d.applies) console.log(`applies: ${Object.entries(d.applies).map(([k, v]) => `${k} ${v.join(' or ')}`).join(', ')} (${C().appliesWords(d.applies)})`);
      // A design entry's source (KD-1): where its tokens live.
      if (d.source) console.log(`source: ${[].concat(d.source).join(', ')}`);
      if (d.check) console.log(`check: ${d.check.mode ?? 'warn'}, forbid ${JSON.stringify(d.check.forbid ?? '')}`);
      // A stack entry's choice (KD-2).
      if (d.uses) console.log(`uses: ${d.uses.tool} for ${d.uses.job}`);
      if (d.alternatives?.length) console.log(`alternatives: ${d.alternatives.join(', ')}`);
      if (d.stack?.length) console.log(`stack: ${d.stack.join(', ')}`);
    }
    if (d.supersedes) console.log(`supersedes: ${d.supersedes}`);
    if (d.plan) console.log(`plan: ${d.plan}`);
    if (linked.length) console.log(`linked from plan entries: ${linked.join(', ')}`);
    if (d.body.trim()) console.log(`\n${d.body.trim()}`);
    return;
  }
  if (json) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          exists: cat.exists,
          prefer: cat.stack?.prefer ?? [],
          reuse: cat.reuse?.rows ?? [],
          dependencies: cat.stack?.deps ?? [],
          decisions: ds.map((d) => ({ id: d.id, kind: d.kind, title: d.title, status: d.status, status_counts: C().effectiveStatus(d, ledger), paths: d.paths, except: d.except, applies: d.applies, source: d.source, uses: d.uses, alternatives: d.alternatives, stack: d.stack, invariant: d.invariant, ...(d.kind === 'zone' ? { keywords: d.keywords, reason: d.reason } : {}) })),
        },
        null,
        2,
      ),
    );
    return;
  }
  if (!cat.exists) {
    console.log(`No catalog in ${catalogRel()}/ yet. ${CLI} catalog init writes a first draft from the manifests.`);
    return;
  }
  const prefer = cat.stack?.prefer ?? [];
  console.log(`Prefer (stack.md): ${prefer.length ? '' : 'none yet'}`);
  for (const p of prefer) console.log(`  ${p.purpose}: ${p.use}`);
  const reuse = cat.reuse?.rows ?? [];
  console.log(`Reuse (reuse.md): ${reuse.length ? '' : 'none yet'}`);
  for (const r of reuse) console.log(`  ${r.purpose}: ${r.symbol} (${r.file})`);
  // The Dependencies table (roadmap 0å KD-3); only when it has rows, so a catalog without one shows as before.
  const deps = cat.stack?.deps ?? [];
  if (deps.length) console.log('Dependencies (stack.md):');
  for (const r of deps) console.log(`  ${r.package}${r.purpose ? `: ${r.purpose}` : ''}${r.docs ? ` (${r.docs})` : ''}`);
  const choices = ds.filter((d) => !C().isNotBuilding(d));
  const nb = ds.filter((d) => C().isNotBuilding(d));
  // Grouped by kind (roadmap 0å KD-0): design language, stack, dependencies, then the plain design choices. A kind with
  // no entry gets no heading, except the design choices, which say "none yet" as before.
  for (const [kind, title] of Object.entries(C().KIND_TITLES)) {
    const mine = choices.filter((d) => d.kind === kind);
    if (!mine.length && kind !== 'decision') continue;
    console.log(`${title} (decisions/): ${mine.length ? '' : choices.length ? 'none' : 'none yet'}`);
    for (const d of mine) console.log(`${row(d, ledger)}${d.applies ? `  (applies to: ${C().appliesWords(d.applies)})` : ''}`);
  }
  // Sensitive zones (PG-5 step 0): only when there is one, so a catalog without zones shows as before.
  const zones = choices.filter((d) => d.kind === 'zone');
  if (zones.length) console.log('Sensitive zones (decisions/):');
  for (const d of zones) console.log(`${row(d, ledger)}${d.reason ? `  (${d.reason})` : ''}`);
  // Roadmap 0f: what the project deliberately does not build, from the same folder.
  if (nb.length) {
    console.log('Not building (decisions/):');
    for (const d of nb) console.log(`${row(d, ledger)}${d.keywords.length ? `  [${d.keywords.join(', ')}]` : ''}`);
  }
  const problems = cat.errors.length + cat.warnings.length;
  if (problems) console.log(`\n${problems} problem(s) in the files: ${CLI} catalog check.`);
}

function check() {
  const r = checkTree(ROOT);
  if (json) {
    console.log(JSON.stringify({ ok: r.errors.length === 0, exists: r.cat.exists, errors: r.errors, warnings: r.warnings }, null, 2));
    if (r.errors.length) process.exit(1);
    return;
  }
  if (!r.cat.exists) {
    console.log(`No catalog in ${catalogRel()}/: nothing to check. ${CLI} catalog init writes a first draft.`);
    return;
  }
  for (const e of r.errors) console.log(`ERROR  ${e}`);
  for (const w of r.warnings) console.log(`WARN   ${w}`);
  // The not-building entries (roadmap 0f) are counted apart, so the design choices' count stays what it was.
  const nb = r.cat.decisions.filter((x) => x?.decision && C().isNotBuilding(x.decision)).length;
  const n = r.cat.decisions.length - nb;
  console.log(
    `${r.errors.length} error(s), ${r.warnings.length} warning(s) in ${C().DIR}/ (${n} design choice(s)${nb ? `, ${nb} not building` : ''}).${r.errors.length ? ' (exit 1)' : ''}`,
  );
  if (r.errors.length) process.exit(1);
}

/**
 * Finishes a store commit that stopped part way on these families (store.journalRecover auto), then refuses with the
 * doctor --fix line while one is still open (report, or a recovery that did not get through), as cli/context.mjs does
 * right after it takes the queue lock (finishStoppedCommits, refuseOpenJournal). A journal nothing can finish any more
 * lets the command go on (the store warns). Only the check itself failing lets it go on too, with a warning.
 */
function settleJournal(families) {
  const st = storeAt();
  try {
    if (CONFIG.store?.journalRecover !== 'report') {
      for (const x of st.recover(families).results) {
        const what = `journal ${x.id} (${(x.families ?? []).join(', ')})`;
        if (x.outcome === 'failed')
          console.error(`WARNING: a store commit that stopped part way could not be finished (${x.reason}): ${what}. It is kept; ${CLI} doctor shows it.`);
        else console.error(`NOTE: finished a store commit that stopped part way (${x.outcome === 'back' ? 'put back the state before it' : 'completed'}): ${what}.`);
      }
    }
    st.refuseOpen(families);
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    console.error(`WARNING: the store journal could not be checked (${e?.message ?? e}).`);
  }
}

function accept() {
  const id = a[2];
  if (!id || id.startsWith('--')) die(USAGE);
  const by = String(a.includes('--by') ? (a[a.indexOf('--by') + 1] ?? '') : '').trim();
  if (!C().OWNER_BY.has(by))
    die(`${CLI} catalog accept needs --by owner: accepting a design choice is the owner's decision. ` +
        "From chat: --by owner with the owner's chat line in --owner-said passes it (no board or terminal step). Nothing was changed.",
    );
  notFromTrack('accept');
  // A commit that stopped part way on the ledger or the decision files is settled BEFORE the reads below (fix round 1,
  // finding 2): the accept text is computed from the decision file read here, so a recovery inside the transaction
  // would land first and then be written over with content from the half state. Finished here (journalRecover auto),
  // or the accept refuses here with the doctor --fix line; the transaction then only refuses (pending 'refuse').
  settleJournal(['decisions', 'ledger']);
  const cat = C().readCatalog(catalogDir(MAIN_TREE));
  const hit = cat.decisions.find((x) => x.decision?.id === id);
  if (!hit) die(`${id} is not in ${C().DIR}/decisions. Nothing was changed.`);
  if (hit.errors.length) die(`${id} has errors; fix them first:\n  ${hit.errors.join('\n  ')}\nNothing was changed.`);
  const r = C().acceptText(hit.source, { by });
  if (r.error) die(`${CLI} catalog accept: ${r.error}. Nothing was changed.`);
  const after = C().parseDecision(hit.name, r.text);
  if (after.errors.length || !after.decision) die(`${CLI} catalog accept: ${after.errors.join('; ')}. Nothing was changed.`);
  // Z-C (roadmap 0z): a choice with supersedes marks the old one superseded in the same step. Checked before anything is
  // written, so a supersedes that points nowhere changes nothing.
  const sup = after.decision.supersedes;
  let old = null;
  if (sup) {
    old = cat.decisions.find((x) => x.decision?.id === sup) ?? null;
    if (!old) die(`${id} supersedes ${sup}, which is not in ${C().DIR}/decisions. Fix the supersedes line first. Nothing was changed.`);
    if (old.decision.status !== 'superseded') {
      const s = C().supersededText(old.source);
      if (s.error) die(`${sup} cannot be marked superseded: ${s.error}. Nothing was changed.`);
      old = { ...old, text: s.text };
    } else old = null; // already superseded: nothing to write
  }
  // One store transaction (rest6), so two accepts at once keep both records: the ledger is read inside it, the record
  // is added, and the record and the decision files are committed together, through the store's journal. The record
  // first: the ledger family is commitFirst (lib/store/families.js), so a file that says accepted with no record reads
  // as unconfirmed, which is the safe side. A commit that stopped part way on these families is finished first, or
  // (store.journalRecover report) the accept refuses with the doctor --fix line instead of writing past it.
  try {
    storeAt().transaction(['decisions', 'ledger'], (tx) => {
      tx.put('ledger', C().recordAccept(ledgerOf(tx.text('ledger')), after.decision, { by }));
      tx.put('decisions', hit.name, r.text);
      if (old) tx.put('decisions', old.name, old.text);
    }, { pending: 'refuse' });
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    throw e;
  }
  if (C().isNotBuilding(after.decision))
    console.log(
      `Accepted ${id} as not building (${after.decision.title}). The file says status: not-building; a new proposal with ` +
        `one of its keywords now gets an INFO line, never a stop. A later change to the keywords needs a new accept. Commit the file yourself.`,
    );
  else
    console.log(
      `Accepted ${id} (${after.decision.title}). The file says status: accepted, and the record in ${C().LEDGER_FILE} holds ` +
        'this invariant, these paths and this check: a later change to them needs a new accept. Commit the file yourself.',
    );
  if (old) console.log(`${sup} is now superseded (decisions/${old.name}): ${id} replaces it. Commit that file too.`);
}

// ---- propose (roadmap 0z Z-B) -------------------------------------------------------------------------------------

/**
 * Writes a proposed design choice into the MAIN tree's catalog under the next free id, then runs check on the tree.
 * Never accepts and never writes over a file. Throws an Error with the reason when the proposal is broken (nothing is
 * written then). Used by `catalog propose` and by `resolve --keep` (cli/owner.mjs). The caller refuses a track first.
 * @returns {{ id: string, file: string, errors: string[], warnings: string[] }} file relative to the tree; errors and
 *   warnings are check's lines about this choice
 */
export function writeProposal({ title, invariant, paths, supersedes = null, plan = null, why = null, kind = null, keywords = null, revisit = null, source = null, except = null, check = null, uses = null, alternatives = null, stack = null, applies = null, reason = null, accepts = null, review_by = null }) {
  const dir = catalogDir(MAIN_TREE);
  const decisionsDir = path.join(dir, 'decisions');
  let names = [];
  // kind not-building (roadmap 0f, lib/notBuilding.js draft): a rejection with its keywords, revisit and source.
  const fields = { title, invariant, paths, supersedes, plan, why, kind, keywords, revisit, source, except, check, uses, alternatives, stack, applies, reason, accepts, review_by };
  // The draft is checked first with a stand-in id, so a broken proposal reserves no number.
  const draft = C().proposalFile({ id: 'D-0000', ...fields });
  if (draft.errors.length) throw new Error(draft.errors.join('; '));
  // The id (LAGRING-1a): one above the files and the owner's record (C.nextDecisionId), and above every id handed out
  // before (store.nextId reserves it in <dataFolder>/id-reservations.json). All under the store lock, the file too: a
  // deleted proposal never frees its number, and two proposals at once get one id each.
  const st = storeAt();
  const { id, r } = st.withLock(() => {
    try {
      names = fs.readdirSync(decisionsDir);
    } catch {
      names = []; // error-ignored: no folder yet, the first id is D-0001
    }
    const floor = Number(C().nextDecisionId(names, readLedger()).slice(2));
    const id = st.nextId('D', { atLeast: floor });
    const r = C().proposalFile({ id, ...fields });
    if (r.errors.length) throw new Error(r.errors.join('; '));
    fs.mkdirSync(decisionsDir, { recursive: true });
    const readme = path.join(decisionsDir, 'README.md');
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, C().DECISIONS_README);
    // wx: a file of that name that came in meanwhile is never written over.
    fs.writeFileSync(path.join(decisionsDir, r.name), r.text, { flag: 'wx' });
    return { id, r };
  });
  const file = `${catalogRel()}/decisions/${r.name}`;
  const mine = (line) => line.includes(id) || line.includes(`decisions/${r.name}`);
  const c = checkTree(MAIN_TREE);
  return { id, file, errors: c.errors.filter(mine), warnings: c.warnings.filter(mine), allErrors: c.errors.length };
}

/**
 * The draft of a design choice from the owner's stored answer to `sp` (roadmap 0z Z-A, lib/catalog.js answerDraft):
 * the question's text, the answer in `resolutions`, and the tasks that wait on the question. Throws when there is no
 * answer to keep. `over` replaces fields (the flags of `catalog propose --from-answer`).
 * ARCHIVE-READERS-1: the question and its answer are read with the archived ones (lib/queueArchive.js
 * withArchivedQuestions, `folder` the data folder), so an answer the archive pass moved is still found; the queue's own
 * copy wins.
 */
export function draftFromAnswer(queue, sp, over = {}, { folder = FOLDER } = {}) {
  const archived = require('./lib/queueArchive.js').withArchivedQuestions(queue, folder);
  const answer = archived.resolutions?.[sp]?.answer;
  if (answer == null || !String(answer).trim()) throw new Error(`${sp} has no stored answer to keep (${CLI} resolve ${sp} --answer "..." first)`);
  const tasks = (queue.tasks ?? []).filter((t) => (t.waiting_on ?? []).includes(sp));
  const d = C().answerDraft({ sp, question: archived.question?.[sp] ?? null, answer, tasks });
  for (const [k, v] of Object.entries(over)) if (v != null && !(Array.isArray(v) && !v.length)) d[k] = v;
  return d;
}

/** Dies when catalog.captureAnswers is off: then nothing turns an answer, or a request, into a draft. */
export function captureOn(what) {
  if (C().setupOf(CONFIG).captureAnswers === 'off')
    die(`${what} is off: catalog.captureAnswers is off in queue.config.json (${CLI} settings set catalog.captureAnswers explicit turns it on). Nothing was written.`);
}

/** The values of a repeated flag, each also split on commas (`--paths a/**,b/**` or `--paths a/** --paths b/**`). */
const listFlag = (flag) =>
  a
    .flatMap((x, i) => (x === flag ? [a[i + 1] ?? ''] : []))
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
const flag = (name) => (a.includes(name) ? String(a[a.indexOf(name) + 1] ?? '') : null);

function propose() {
  notFromTrack('propose');
  captureOn(`${CLI} catalog propose`);
  let title = flag('--title');
  let invariant = flag('--invariant');
  let paths = listFlag('--paths');
  const supersedes = flag('--supersedes');
  let plan = flag('--plan');
  let why = flag('--why');
  const fromAnswer = flag('--from-answer');
  // --not-building (roadmap 0f): a rejection by hand, e.g. from a plan's "not now" list. No invariant or paths: it
  // binds no code. The keywords default to the title's words; the owner accepts it like any choice.
  if (a.includes('--not-building')) {
    if (!title) die(`${CLI} catalog propose --not-building --title "<what we do not build>" [--why "..."] [--keywords a,b] [--revisit "<date or condition>"] [--source "..."] [--supersedes <D-id>]`);
    const d = NB().draft({ title, why, source: flag('--source'), keywords: listFlag('--keywords'), revisit: flag('--revisit') });
    let r;
    try {
      r = writeProposal({ ...d, supersedes, plan });
    } catch (e) {
      die(`${CLI} catalog propose: ${e.message}. Nothing was written.`);
    }
    if (json) {
      console.log(JSON.stringify({ ok: true, id: r.id, file: r.file, errors: r.errors, warnings: r.warnings }, null, 2));
      return;
    }
    console.log(`Proposed ${r.id} (not building): ${r.file}. Keywords: ${d.keywords.join(', ') || 'none'}. It matches nothing until the owner accepts it.`);
    for (const e of r.errors) console.log(`ERROR  ${e}`);
    console.log(`Next: sharpen the keywords and the revisit line, then ${CLI} catalog accept ${r.id} --by owner ${OWNER_SAID}. Commit the file yourself.`);
    return;
  }
  if (fromAnswer) {
    // Z-A: the owner's stored answer as the draft; the other flags replace its fields.
    let d;
    try {
      d = draftFromAnswer(read(), fromAnswer, { title, invariant, paths, plan, why });
    } catch (e) {
      die(`${CLI} catalog propose: ${e.message}. Nothing was written.`);
    }
    ({ title, invariant, paths, plan, why } = d);
  }
  // --applies class:D,label:visual (roadmap 0å KD-6): the task categories it reaches besides its paths; a value per
  // item, the same dimension again is OR (class:D,class:K), different dimensions are AND.
  let applies = null;
  const appliesItems = listFlag('--applies');
  if (appliesItems.length) {
    applies = {};
    for (const item of appliesItems) {
      const at = item.indexOf(':');
      const dim = at > 0 ? item.slice(0, at).trim() : '';
      const value = at > 0 ? item.slice(at + 1).trim() : '';
      if (!C().APPLIES_DIMS.includes(dim) || !value)
        die(`${CLI} catalog propose --applies takes <dimension>:<value> items, e.g. --applies class:D,label:visual (dimensions: ${C().APPLIES_DIMS.join(', ')}). Nothing was written.`);
      applies[dim] ??= [];
      if (!applies[dim].includes(value)) applies[dim].push(value);
    }
  }
  // A risk acceptance (roadmap 0å KD-4): --kind dependency --accepts GHSA-...,CVE-... --review-by YYYY-MM-DD. It binds no
  // code, so --paths may be left out.
  const accepts = listFlag('--accepts');
  const reviewBy = flag('--review-by');
  if (!title || invariant == null || (!paths.length && !supersedes && !applies && !accepts.length))
    die(`${CLI} catalog propose --title "..." --invariant "<one sentence that can be checked>" --paths "<glob>[,<glob>]" [--applies class:D,label:visual] [--supersedes D-0001] [--plan PL-...] [--why "..."]`);
  if (supersedes) {
    // Idea C: a choice that replaces another starts from its paths and plan; the owner narrows them before the accept.
    const old = C().readCatalog(catalogDir(MAIN_TREE)).decisions.find((x) => x.decision?.id === supersedes)?.decision;
    if (!old) die(`${supersedes} is not in ${C().DIR}/decisions, so nothing can supersede it. Nothing was written.`);
    if (!paths.length && !applies) paths = old.paths;
    applies ??= old.applies ?? null;
    plan ??= old.plan;
  }
  // --kind and --except (roadmap 0å KD-0): a design or stack entry, and the paths inside --paths it does not apply to.
  const kind = flag('--kind');
  if (kind != null && !C().KINDS.filter((k) => k !== 'not-building').includes(kind))
    die(`${CLI} catalog propose --kind must be one of ${C().KINDS.filter((k) => k !== 'not-building').join(', ')} (a rejection is --not-building). Nothing was written.`);
  const except = listFlag('--except');
  // A stack entry (roadmap 0å KD-2): --uses job:tool, --alternatives a,b (chosen against), --stack a,b (check words).
  const usesFlag = flag('--uses');
  let uses = null;
  if (usesFlag != null) {
    const at = usesFlag.lastIndexOf(':');
    if (at <= 0 || at === usesFlag.length - 1) die(`${CLI} catalog propose --uses must be <job>:<tool>, e.g. --uses "dates:dayjs". Nothing was written.`);
    uses = { job: usesFlag.slice(0, at).trim(), tool: usesFlag.slice(at + 1).trim() };
  }
  const alternatives = listFlag('--alternatives');
  const stackWords = listFlag('--stack');
  if ((uses || alternatives.length || stackWords.length) && kind !== 'stack')
    die(`${CLI} catalog propose: --uses, --alternatives and --stack need --kind stack. Nothing was written.`);
  if ((accepts.length || reviewBy != null) && kind !== 'dependency')
    die(`${CLI} catalog propose: --accepts and --review-by need --kind dependency. Nothing was written.`);
  let r;
  try {
    r = writeProposal({ title, invariant, paths, supersedes, plan, why, kind, except, uses, alternatives, stack: stackWords, applies, accepts, review_by: reviewBy });
  } catch (e) {
    die(`${CLI} catalog propose: ${e.message}. Nothing was written.`);
  }
  if (json) {
    console.log(JSON.stringify({ ok: true, id: r.id, file: r.file, errors: r.errors, warnings: r.warnings }, null, 2));
    return;
  }
  console.log(`Proposed ${r.id}: ${r.file} (status: proposed; it binds nothing until the owner accepts it).`);
  for (const e of r.errors) console.log(`ERROR  ${e}`);
  for (const w of r.warnings) console.log(`WARN   ${w}`);
  console.log(`catalog check: ${r.errors.length} error(s), ${r.warnings.length} warning(s) for ${r.id}.`);
  console.log(
    `Next: read it and sharpen the invariant and the paths, then ${CLI} catalog accept ${r.id} --by owner ${OWNER_SAID}. ` +
      'The folder is a protected path: commit the file yourself.',
  );
}

// ---- zones (PG-5, lib/zoneScan.js) --------------------------------------------------------------------------------

/** The starter scan's zone candidates for a tree, against the zones already in its catalog (any status). */
export function zoneCandidatesIn(root) {
  const ZS = require('./lib/zoneScan.js');
  const existing = C().readCatalog(catalogDir(catalogHome(root)))
    .decisions.map((x) => x.decision)
    .filter((d) => d?.kind === 'zone');
  return ZS.zoneCandidates({
    files: trackedFiles(root) ?? [],
    readFile: treeFs(root).read,
    migrationsFolder: CONFIG.migrations?.folder ?? null,
    existing,
  });
}

/**
 * `catalog zones [--write] [--json]`: what the starter scan proposes. Without --write it only prints; with it, each
 * candidate is written as a proposed zone in the main tree's catalog. Nothing counts until the owner accepts it.
 */
function zones() {
  const ZS = require('./lib/zoneScan.js');
  const write = a.includes('--write');
  if (write) notFromTrack('zones --write');
  const list = zoneCandidatesIn(write ? MAIN_TREE : ROOT);
  if (!write) {
    if (json) {
      console.log(JSON.stringify({ ok: true, candidates: list }, null, 2));
      return;
    }
    if (!list.length) {
      console.log('No zone candidates: the scan found no migrations, public contracts, sign-in or encryption code that the catalog does not cover already.');
      return;
    }
    console.log(`Zone candidates (${list.length}), from what the tree shows. Nothing is added yet:`);
    for (const c of list) {
      console.log(`  ${c.title}: ${c.paths.join(', ')}`);
      console.log(`    why: ${c.reason}`);
      console.log(`    keywords: ${c.keywords.join(', ')}`);
    }
    console.log(
      `Next: ${CLI} catalog zones --write writes them as proposed entries. A proposed zone changes nothing until you ` +
        `accept it (${CLI} catalog accept <D-id> --by owner ${OWNER_SAID}); edit or delete the files you disagree with.`,
    );
    return;
  }
  const written = [];
  for (const c of list) {
    try {
      written.push({ ...writeProposal(ZS.proposalOf(c)), title: c.title });
    } catch (e) {
      die(`${CLI} catalog zones --write: ${e.message}. ${written.length ? `Written so far: ${written.map((w) => w.id).join(', ')}.` : 'Nothing was written.'}`);
    }
  }
  if (json) {
    console.log(JSON.stringify({ ok: true, written: written.map((w) => ({ id: w.id, file: w.file, title: w.title, errors: w.errors })) }, null, 2));
    return;
  }
  if (!written.length) {
    console.log('No zone candidates to write.');
    return;
  }
  for (const w of written) console.log(`Proposed ${w.id} (zone): ${w.title}, ${w.file}`);
  console.log(
    `They change nothing until you accept them: read each, narrow the paths and keywords, then ${CLI} catalog accept ` +
      `<D-id> --by owner ${OWNER_SAID}` + ', or delete the file. The folder is a protected path: commit the files yourself.',
  );
}

/** The code index of the tree the command runs in, refreshed from the cache; dies when git cannot list the tree. */
function indexHere() {
  const r = CI().refresh(ROOT, { dataFolder: FOLDER, fresh: true });
  if (!r) die(`${CLI} catalog: git cannot list the files of ${ROOT}, so there is no code index.`);
  return r;
}

function index() {
  const { index: idx, stats } = indexHere();
  const problems = Object.entries(idx.files).flatMap(([f, e]) => e.problems.map((p) => `${f}: ${p}`));
  if (json) {
    console.log(JSON.stringify({ ok: true, file: CI().FILE, stats, problems }, null, 2));
    return;
  }
  console.log(
    `Code index: ${stats.files} files, ${stats.scanned} read, ${stats.reused} from the cache; ` +
      `${stats.shared} tagged @shared, ${stats.exports} exports (${CI().FILE} in the data folder).`,
  );
  for (const p of problems.slice(0, 20)) console.log(`  ${p}`);
  if (problems.length > 20) console.log(`  and ${problems.length - 20} more`);
}

function find() {
  const query = a
    .slice(2)
    .filter((x) => !x.startsWith('--'))
    .join(' ')
    .trim();
  if (!query) die(`${CLI} catalog find <word...>: say what to look for, e.g. ${CLI} catalog find date`);
  const { index: idx } = indexHere();
  const cat = C().readCatalog(catalogDir(catalogHome(ROOT)));
  const r = CI().search({ index: idx, catalog: cat, query, ledger: readLedger() });
  if (json) {
    console.log(JSON.stringify({ ok: true, query, total: r.total, rows: r.rows }, null, 2));
    return;
  }
  for (const l of CI().findLines(r, { query, index: idx })) console.log(l);
}

export async function cmdCatalog() {
  const sub = a[1];
  if (sub === 'init') return init();
  if (sub === 'show') return show();
  if (sub === 'check') return check();
  if (sub === 'accept') return accept();
  if (sub === 'propose') return propose();
  if (sub === 'find') return find();
  if (sub === 'index') return index();
  if (sub === 'zones') return zones();
  // The dependency audit (roadmap 0å KD-4): its own module, loaded only when asked for (it is the one that uses the network).
  if (sub === 'deps') return import('./depsAudit.mjs').then((m) => m.cmdDepsAudit());
  die(USAGE);
}

// ---- The check rules at receive and merge (lib/catalogChecks.js, bolk B6) ------------------------------------------

/**
 * The check rules of the main tree's catalog tried on a diff, or null when there is nothing to try (catalog.checks off,
 * no catalog, no choice with a check). Read from the main tree like the excerpt, never from the track's branch: a track
 * cannot loosen the rule it is measured against (the folder is also a protected path). Throws on a read error; the
 * callers say so in one line and go on.
 */
export function catalogRules(diff) {
  const setup = C().setupOf(CONFIG);
  if (!setup.checks) return null;
  const cat = C().readCatalog(catalogDir(MAIN_TREE));
  if (!cat.exists) return null;
  const decisions = cat.decisions.map((x) => x.decision).filter((d) => d && d.check != null);
  if (!decisions.length) return null;
  return CC().assess({ decisions, ledger: readLedger(), diff, setup });
}

/**
 * The main tree's stack entries with the status that counts (lib/catalog.js stackChoices, roadmap 0å KD-2), for V3 at
 * receive: a dependency note names the entry an added package goes against. [] without a catalog.
 */
export function stackChoicesNow() {
  const cat = C().readCatalog(catalogDir(MAIN_TREE));
  return cat.exists ? C().stackChoices(cat, readLedger()) : [];
}

/**
 * The gate proposals for the rules this delivery broke that were broken in 3 separate tasks (lib/catalog.js, counted
 * from catalog_checks on the tasks and the archive). Only with learning.proposals on; through lib/knownBugGate.js decide,
 * so the same rule again extends its open task, a cancelled one stays declined, and the cap shared with the inspection
 * queue and the GATE lines holds. Always proposed, never approved. Returns the lines to print; never throws.
 */
export function proposeRuleGates(result, { from = null } = {}) {
  const out = [];
  try {
    if (!require('./lib/findingRepeats.js').setupOf(CONFIG).proposals || !fs.existsSync(FILE)) return out;
    const KBG = require('./lib/knownBugGate.js');
    const archived = require('./lib/queueArchive.js').load(FOLDER).tasks;
    const due = CC().dueRules(result, [...(read().tasks ?? []), ...archived], { gateAfter: C().setupOf(CONFIG).gateAfter });
    for (const x of due) {
      const queue = read();
      const known = [...(queue.tasks ?? []), ...archived];
      const d = KBG.decide({ title: CC().gateTitle(x.rule), tasks: known, mode: 'propose' });
      if (d.action === 'extend') {
        const h = x.rule.hits[0];
        const seen = { from, where: h ? `${h.file}:${h.line}` : null, detail: `the check rule of ${x.rule.id} was broken again` };
        const changed = edit((q) => {
          const o = q.tasks.find((t) => t.id === d.task.id);
          if (!o || o.status === 'picked') return false; // a running track has already read its mission
          const mission = KBG.extendedMission(o, seen);
          if (!mission) return false;
          o.mission = mission;
          return true;
        });
        if (changed) out.push(`CATALOG: ${d.task.id} already proposes a lint rule for ${x.rule.id}; the new place was added to it.`);
        continue;
      }
      if (d.action === 'full') {
        out.push(
          `CATALOG: the rule of ${x.rule.id} was broken in ${x.tasks.length} separate tasks, but ${KBG.SHARED_MAX} proposals already wait ` +
            `for you, so no lint rule is proposed yet (${CLI} gate list, ${CLI} inspection).`,
        );
        continue;
      }
      if (d.action !== 'add') continue; // exists or declined: nothing new
      if (!LM.isLite(CONFIG)) ensureProject();
      const id = KBG.nextId(known);
      const task = { ...CC().proposalTask(x, { id, from }), ...(queue.projects?.cicd ? { project: 'cicd' } : {}) };
      const r = addTask(task);
      if (!r.ok) {
        out.push(`CATALOG: the lint proposal for ${x.rule.id} could not be added (${r.output}); nothing is blocked on it.`);
        continue;
      }
      out.push(
        `CATALOG: proposed ${id}: the rule of ${x.rule.id} was broken in ${x.tasks.length} separate tasks (${x.tasks.slice(0, 5).join(', ')}), ` +
          `so it belongs in the project's own lint. ${CLI} approve ${id} lets it be built, ${CLI} cancel ${id} declines it.`,
      );
    }
  } catch (e) {
    out.push(`CATALOG: the lint proposal failed (${e?.message ?? e}); nothing is blocked on it.`);
  }
  return out;
}
