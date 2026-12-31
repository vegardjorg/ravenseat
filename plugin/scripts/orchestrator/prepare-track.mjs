#!/usr/bin/env node
// =============================================================
// prepare-track.mjs: makes an agent worktree ready for a track in one call. See docs/orchestration.md and
// docs/mission-template.md (track protocol).
//
// WHY: without this every track spends several calls on links, copying and branch switching before the first code change.
// The dependency folders (config().sharedLinks, default node_modules) are linked to mainTree instead of being
// installed again. The rule is therefore: link, NEVER `npm install` in the worktree (it would write straight into the
// main tree's folder, which the owner and the other tracks use).
//
// What the script does (idempotent; feel free to run it again):
//   1. Refuses to run in mainTree (only in a worktree).
//   2. Creates links for each path in config().sharedLinks to mainTree if they are missing: junction on Windows
//      (PowerShell New-Item -ItemType Junction), symlink otherwise. Warns if one of them is a real folder.
//      If the folder is missing in mainTree, it is skipped with a warning.
//   3. If config().migrations.environmentFile is set and the file exists in mainTree but not in the worktree, it is copied
//      (it is often gitignored, and the push guard needs it to see which environment is linked).
//   4. Creates the scratchpad subfolder <scratchpad>/<TRACK>/.
//   5b. (after the branch) Copies the gitignored files in worktree.copyFiles from mainTree (lib/worktreeSetup.js, ECO-3);
//      then the worktree.created user hook runs (a setup step such as prisma generate).
//   4b. Writes the agent push block marker into the worktree's own git dir (lib/agentPushBlock.js, owner decision B1):
//      the pre-push block then stops any push from here. With a relative core.hooksPath (husky) it installs the block in
//      the worktree's own hooks folder too, unless git tracks that folder.
//   5. `git checkout -B <branch> <base>` if the worktree is not already on the branch. Refuses if that would throw away
//      uncommitted changes or commits not on the base. If the branch already exists with commits ahead of the base
//      (after `queue.mjs release` or a continuation), it becomes `git switch <branch>` without -B.
//      With --continue (fix round or continuation in a new agent): the branch MUST exist, and it is always
//      `git switch <branch>` without reset. Own commits are counted on the branch against the base, so it does not matter
//      that the base is ahead of the branch.
//      Another worktree that has the branch checked out (WT-RELEASE-1, with and without --continue): a clean one is
//      detached and named in the READY line; one with changes, and the main checkout, refuses with the path.
//   6. Writes <scratchpad>/<TRACK>/context-pack.md (CTX-PACK-1, lib/contextPack.js): per owned file of the task its
//      exports with line numbers, importers, tests with the run command and last 5 commits, capped at about 2,500
//      tokens. Best effort: a failure is one "context pack skipped (...)" part of the READY line, never a DENIES.
//   7. Writes one status line (READY / DENIES).
//
// Use:
//   node scripts/orchestrator/prepare-track.mjs <TRACK> [--branch <name>] [--scratchpad <root-folder>] [--base <ref>]
//        [--continue]
//   Defaults: --branch <branchPrefix><TRACK> (config().branchPrefix, default queue/), --base config().baseBranch,
//   --scratchpad <os.tmpdir()>/queue-track.
//   Fix round: node scripts/orchestrator/prepare-track.mjs X-r1 --branch queue/X --continue --scratchpad "…"
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const {
  continueDecision,
  branchDecision,
  freeBranchHolders,
  heldText,
  holderLines,
  trackLinks,
  missingLinkWarning,
} = require('./lib/orchestratorHelp.js');
const { config } = require('./lib/queueConfig.js');
const K = config();

const a = process.argv.slice(2);
const val = (name, standard) => {
  const i = a.indexOf(name);
  return i >= 0 && a[i + 1] !== undefined ? a[i + 1] : standard;
};
const TRACK = a[0] && !a[0].startsWith('--') ? a[0] : undefined;
if (!TRACK) {
  console.error(
    'use: prepare-track.mjs <TRACK> [--branch <name>] [--scratchpad <root-folder>] [--base <ref>] [--continue]',
  );
  process.exit(2);
}
const BRANCH = val('--branch', `${K.branchPrefix}${TRACK}`);
const BASE = val('--base', require('./lib/pullRequest.js').trackBaseOf(K));
const CONTINUE = a.includes('--continue');
const SCRATCH = path.resolve(val('--scratchpad', path.join(os.tmpdir(), 'queue-track')), TRACK);

const deny = (reason) => {
  console.log(`DENIES ${TRACK}: ${reason}`);
  process.exit(1);
};

// Works in the worktree we are in (cwd), not where the script lives: the script can be run from mainTree with
// cwd in the worktree, and then it is the worktree that must be prepared.
function git(...args) {
  const r = spawnSync('git', args, { cwd: process.cwd(), encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), error: (r.stderr || '').trim() };
}

const top = git('rev-parse', '--show-toplevel');
if (!top.ok) deny('not in a git tree');
const WT = path.resolve(top.out);
const common = path.resolve(WT, git('rev-parse', '--git-common-dir').out);
const own = path.resolve(WT, git('rev-parse', '--git-dir').out);
if (common === own) deny(`${WT} is mainTree, not a worktree`);
const MAIN = path.dirname(common);

const status = [];

// ---------- 2. links ----------
function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink(); // Node reports NTFS junctions as symbolic links
  } catch {
    return null; // does not exist
  }
}
const ps = (s) => `'${s.split("'").join("''")}'`;

/** Creates a folder link: junction on Windows (does not require admin rights), symlink otherwise. */
function makeLink(filePath, measure) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (process.platform === 'win32') {
    // A junction through node itself (no admin rights needed, as New-Item -ItemType Junction): one powershell.exe start
    // per link cost about a second (audit 11.12). PowerShell stays as the fallback when node's call fails.
    try {
      fs.symlinkSync(path.resolve(measure), filePath, 'junction');
      return '';
    } catch {
      /* below */
    }
    const r = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `New-Item -ItemType Junction -Path ${ps(filePath)} -Target ${ps(measure)} | Out-Null`,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    return (r.stderr || '').trim();
  }
  try {
    fs.symlinkSync(measure, filePath, 'dir');
    return '';
  } catch (e) {
    return e?.message ?? String(e);
  }
}

let made = 0;
// The list is shared with cleanup-worktree.mjs (both read config().sharedLinks via trackLinks), so the cleanup always
// knows every link we create here.
for (const rel of trackLinks(K.sharedLinks)) {
  const filePath = path.join(WT, ...rel.split('/'));
  const measure = path.join(MAIN, ...rel.split('/'));
  const link = isLink(filePath);
  if (link === true) continue;
  if (link === false) {
    status.push(`WARNING ${rel} is a real folder (npm install in the worktree?), not a link`);
    continue;
  }
  if (!fs.existsSync(measure)) {
    // U1: a node_modules link in a project with no package.json there says nothing (lib/orchestratorHelp.js).
    const warning = missingLinkWarning(rel, (p) => fs.existsSync(path.join(MAIN, ...p.split('/'))));
    if (warning) status.push(warning);
    continue;
  }
  const error = makeLink(filePath, measure);
  if (isLink(filePath) !== true) deny(`could not create link ${rel}: ${error}`);
  made++;
}
status.push(`links ok${made ? ` (made ${made})` : ''}`);

// ---------- 3. environment file (optional) ----------
const environmentFile = K.migrations?.environmentFile;
if (environmentFile) {
  const here = path.resolve(WT, environmentFile);
  const source = path.resolve(MAIN, environmentFile);
  if (!fs.existsSync(here) && fs.existsSync(source)) {
    fs.mkdirSync(path.dirname(here), { recursive: true });
    fs.copyFileSync(source, here);
    status.push(`${environmentFile} copied`);
  }
}

// ---------- 4. scratchpad ----------
fs.mkdirSync(SCRATCH, { recursive: true });
status.push(`scratchpad ${SCRATCH}`);

// ---------- 4b. agent push block (owner decision B1, lib/agentPushBlock.js) ----------
// The marker in this worktree's own git dir makes the pre-push block stop a push from here, also one the push guard
// never saw. A relative core.hooksPath (husky) points at a folder in this worktree: the block goes there too.
{
  const APB = require('./lib/agentPushBlock.js');
  const pb = APB.prepareWorktree(WT, MAIN, K);
  if (!pb.marker) status.push('WARNING could not mark the worktree for the agent push block');
  else if (['unsupported', 'error', 'tracked', 'not-ignored'].includes(pb.result))
    status.push(`WARNING agent push block not installed in ${pb.dir} (${pb.result})`);
  else if (APB.enabledIn(K)) status.push('push block on');
}

// ---------- 5. branch ----------
if (!git('rev-parse', '--verify', '--quiet', BASE).ok) deny(`cannot find ${BASE}`);
const current = git('branch', '--show-current').out;
// AUD-B1-3 (6a): a git read that fails (index.lock, I/O) must never read as "clean" or "no commits": that could turn a
// switch into `checkout -B` and leave the branch's commits only in the reflog. Fail closed; nothing has changed yet.
const readOrDeny = (r, what) => {
  if (!r.ok) deny(`git could not read ${what}, so the branch is not touched (try again): ${r.error}`);
  return r.out;
};
const dirty = readOrDeny(git('status', '--porcelain', '--untracked-files=no'), 'the worktree status').length > 0;
// PR-FLOW-1: with the remote's base as BASE, a new worktree still opens at the local base. Commits that are only there are
// the local base's, not this worktree's own, so leaving them behind loses nothing.
const localBase = `refs/heads/${K.baseBranch}`;
const kept = BASE.startsWith('refs/remotes/') && git('rev-parse', '--verify', '--quiet', localBase).ok ? [`^${localBase}`] : [];
const ownCommits = Number(readOrDeny(git('rev-list', '--count', `${BASE}..HEAD`, ...kept), `the commits on HEAD`)) || 0;
// If the target branch already exists with commits ahead of the base (after `queue.mjs release`, or a continuation in a new
// worktree), we switch to it and never reset it with -B: the commits would then only remain in the reflog.
const measureExists = git('rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`).ok;
const measureCommits = measureExists
  ? Number(readOrDeny(git('rev-list', '--count', `${BASE}..refs/heads/${BRANCH}`), `the commits on ${BRANCH}`)) || 0
  : 0;
// --continue: take over an existing branch without reset.
const b = CONTINUE
  ? continueDecision({
      current,
      branch: BRANCH,
      exists: measureExists,
      dirty,
      // Only commits that would be left dangling count: those on neither the base nor the branch we switch to. A
      // worktree that `resume` detached sits exactly on the branch tip, and was once refused here (R5, 2026-11-08).
      ownCommits: measureExists
        ? Number(readOrDeny(git('rev-list', '--count', 'HEAD', `^${BASE}`, `^refs/heads/${BRANCH}`, ...kept), 'the commits only on HEAD')) || 0
        : ownCommits,
      base: BASE,
    })
  : branchDecision({ current, branch: BRANCH, dirty, ownCommits, measureCommits, base: BASE });
if (b.action === 'deny') deny(`will not switch to ${BRANCH}: ${b.reason}`);
// WT-RELEASE-1: only now, when this worktree itself can take the branch, is another worktree that holds it touched.
if (b.action !== 'keep' && measureExists) {
  const textOrNull = (r) => (r.ok ? r.out : null);
  const holders = freeBranchHolders({
    list: textOrNull(git('worktree', 'list', '--porcelain')),
    git: (args) => textOrNull(git(...args)),
    branch: BRANCH,
    except: WT,
  });
  if (holders.held.length)
    deny(`will not switch to ${BRANCH}: ${holders.held.map((h) => heldText(h, BRANCH)).join('; ')}, then run again`);
  status.push(...holderLines(holders, BRANCH));
}
if (b.action === 'switch') {
  const r = git('switch', BRANCH);
  if (!r.ok)
    deny(
      `git switch ${BRANCH} failed (the branch has ${measureCommits} commit(s) ahead of ${BASE} and is not reset): ${r.error}`,
    );
}
if (b.action === 'checkout') {
  // --no-track: from a remote's branch git would set that branch as the upstream, and a plain `git push` could aim at it.
  const r = git('checkout', ...(BASE.startsWith('refs/remotes/') ? ['--no-track'] : []), '-B', BRANCH, BASE);
  if (!r.ok) deny(`git checkout -B ${BRANCH} ${BASE} failed: ${r.error}`);
}
const sha = git('rev-parse', '--short', 'HEAD').out;
const baseSha = git('rev-parse', '--short', BASE).out;

// Own commits on the branch we are now on, against the base: for --continue that is the track's work so far.
const nowCommits = Number(git('rev-list', '--count', `${BASE}..HEAD`).out) || 0;
const branchText = CONTINUE
  ? ` (continues, ${nowCommits} own commit(s) ahead of ${BASE} ${baseSha})`
  : b.action === 'checkout'
    ? ` (new from ${BASE} ${baseSha})`
    : b.action === 'switch'
      ? ` (existing branch taken over, ${measureCommits} commit(s) ahead of ${BASE} ${baseSha})`
      : ` (base ${BASE} ${baseSha})`;

// ---------- 5b. worktree.copyFiles (ECO-3, lib/worktreeSetup.js) ----------
// The gitignored local files the project lists (an .env.test) are copied from mainTree, after the branch is set and
// before the worktree.created hook (a setup step such as prisma generate needs them). Names only, never contents; a
// refused entry is a WARNING part and the track still starts.
{
  const WS = require('./lib/worktreeSetup.js');
  status.push(...WS.copyLines(WS.copyFiles({ main: MAIN, worktree: WT, list: K.worktree?.copyFiles })));
}
{ const UHL = require('./lib/lifecycle.js'); const uhw = UHL.worktreeCreated({ worktree: WT, gitDir: own, track: TRACK, branch: BRANCH }); for (const w of uhw.warnings) status.push(w); if (uhw.stop) deny([uhw.stop, ...UHL.worktreeStopToWaiting(uhw.waiting)].join('; ')); }
// ---------- 6. context pack (CTX-PACK-1, lib/contextPack.js) ----------
// A short map of the task's owned files in <scratchpad>/<TRACK>/context-pack.md: exports with lines, importers, tests
// with the run command, the last 5 commits. Best effort on the branch just set: it never denies, and a track works
// the same without it. The task is read from the queue file (a fix round X-r1 is task X).
let startLines = []; // CTX-START-1: the start block printed under the READY line
/**
 * PICK-TRIM-1: the test pick's scanCode from scripts/codeScanner.mjs, loaded read-only when the file is the Ravenseat
 * scanner (its head line and export are checked first, so a project's own file with the same name is never run).
 * Null otherwise: the context pack then reads imports with a regex.
 */
async function loadCodeScanner(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!/scripts\/codeScanner\.mjs: the code scanner of the Ravenseat test pick/.test(text) || !/export function scanCode\(/.test(text)) return null;
    const scannerUrl = pathToFileURL(file).href;
    // test-pick: computed load of the code scanner checked above (its path is built at run time from this file's place)
    const mod = await import(scannerUrl);
    return typeof mod.scanCode === 'function' ? mod.scanCode : null;
  } catch {
    return null; // error-ignored: no scanner, the pack uses its regex
  }
}
/**
 * The round's prompt (prompt-<TRACK>.md) and the findings file it names, as reference text, or ''. The prompt is in the
 * scratchpad root, or in the default scratchpad when the root is only the work folders' (lib/scratchRoots.js promptRoots).
 */
function roundRefText(track, dataDir, saved) {
  const readOrNull = (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null; // error-ignored: no prompt or findings file, so no extra references
    }
  };
  const roots = require('./lib/scratchRoots.js').promptRoots(path.dirname(SCRATCH), saved, { folder: dataDir, gitRoot: process.env.QUEUE_GIT ?? MAIN });
  const prompt = roots.reduce((found, root) => found ?? readOrNull(path.join(root, `prompt-${track}.md`)), null);
  return require('./lib/contextPack.js').roundRefText(prompt, readOrNull);
}
{
  const t0 = Date.now();
  let note = 'context pack skipped (no owned files)';
  try {
    const { dataFolder } = require('./lib/queueConfig.js');
    const queueFile = path.join(dataFolder(), 'queue.json');
    const queue = fs.existsSync(queueFile) ? JSON.parse(fs.readFileSync(queueFile, 'utf8')) : { tasks: [] };
    const ids = [TRACK, TRACK.replace(/-r\d+$/i, '')];
    const task = (queue.tasks ?? []).find((t) => ids.includes(t?.id));
    if (!task) note = 'context pack skipped (no task in the queue)';
    const ownedFiles = [...(task?.owned_files ?? []), ...(task?.shared_patch ?? [])].filter((p) => typeof p === 'string');
    // CTX-START-1: without owned files the code paths the mission and the read-first list name are navigation candidates
    // only (never ownership); the map then says so.
    const CP0 = require('./lib/contextPack.js');
    // AUD-B1-2 (12a): a long mission is stored as a path (<dataFolder>/mission/<id>.md); read the file it names.
    const MP = require('./lib/missionPath.js');
    const body = CP0.missionBody(task?.mission, (m) => MP.readMissionText(m, { roots: [WT, MAIN], dataFolder: dataFolder() }));
    const missionText = [body, ...(task?.reads ?? [])].filter((s) => typeof s === 'string').join('\n');
    const { owned, navOnly } = task
      ? CP0.ownedOrCandidates(ownedFiles, missionText, (p) => fs.existsSync(path.join(WT, p)))
      : { owned: ownedFiles, navOnly: false };
    if (owned.length) {
      const CP = CP0;
      // The test pick's lexer, read-only, from the plugin's own repo copy (absent in an installed plugin: regex then).
      // PICK-TRIM-1: from its own module, so a change to the pick rules does not reach this file (and merge, receive).
      const here = path.dirname(fileURLToPath(import.meta.url));
      const scan = await loadCodeScanner(path.resolve(here, '..', '..', '..', 'scripts', 'codeScanner.mjs'));
      // Known root files that only the main tree has (local config, plans/): not in a fresh worktree.
      const mainOnly = CP.mainOnlyFiles(
        (p) => fs.existsSync(path.join(MAIN, p)),
        (p) => fs.existsSync(path.join(WT, p)),
      );
      const r = await CP.writeContextPack({
        root: WT,
        track: TRACK,
        owned,
        reads: task?.reads ?? [],
        folder: SCRATCH,
        scan,
        started: t0,
        // A fix round's prompt and findings file hold the review references (file:line name): resolved like the mission's.
        mission: /-r\d+$/i.test(TRACK) ? [missionText, roundRefText(TRACK, dataFolder(), task?.scratchpad)].filter(Boolean).join('\n') : missionText,
        mainOnly,
        mainTree: MAIN,
        runFiles: K.tests?.runFiles ?? null,
        navOnly,
      });
      note = r.error ? `context pack skipped (${r.error})` : `context pack ${r.file} (${r.ms} ms)`;
      if (!r.error && r.start?.length) startLines = r.start;
    }
  } catch (e) {
    note = `context pack skipped (${String(e?.message ?? e).slice(0, 120)})`;
  }
  status.push(note);
}
// The first line stays as parsers match it (^READY <ID>:); the start block follows on the lines below.
console.log(
  require('./lib/contextPack.js').readyOutput(
    `READY ${TRACK}: branch ${BRANCH} @ ${sha}${branchText}, ${status.join(', ')}`,
    startLines,
  ),
);
const time = require('./lib/trackClock.js').timeLineHere({ cwd: WT, prefix: K.branchPrefix });
if (time) console.log(time);
