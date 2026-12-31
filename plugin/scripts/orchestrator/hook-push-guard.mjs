#!/usr/bin/env node
// =============================================================
// hook-push-guard.mjs: PreToolUse hook (Bash/PowerShell) that stops the expensive and irreversible commands before
// they run: forced push, push of branches other than baseBranch, and migration push to an environment that is not
// allowed (see lib/pushGuard.js for the rules and the reasoning, and docs/orchestration.md).
//
// What it does: reads the hook payload from stdin, finds the current branch and (when migrations.environmentFile is set)
// the contents of the environment file, and asks lib/pushGuard.js. The answer is "ask" (Claude Code shows a confirmation
// dialog), "deny" (blocked, with reason) or nothing (normal flow).
//
// Fails OPEN, except for the irreversible pushes: an internal error (a module that does not load, a rule that throws,
// git missing) gives a line on stderr and exit 0 without a decision, so the guard never stops normal work because of a
// bug in itself. A forced push, a branch delete or --mirror is still denied then (lib/pushGuardFallback.js, a coarse
// rule with no requires): the plugin has no deny list in the settings behind the guard, so without the fallback one bug
// meant no guard at all. An invalid payload gives no decision. If node is missing on PATH, the hook gets exit 127, which
// Claude Code treats as non-blocking.
//
// For every subagent (owner decision B3, lib/agentGuard.js: the queue's own types always, any other agent_type unless
// agentGuard.except names it) it also assesses network calls (curl, iwr, | sh, an unknown npx package); see lib/pushGuard.js.
// The orchestrator (the main session, no agent_type) is not affected.
//
// The batch size (config().push, lib/pushBatch.js guardQuestion): in push mode threshold a plain push of baseBranch by the
// orchestrator gets "ask" when fewer than push.minTasks merged tasks are unpushed. Counting costs ONE git call, made
// only when such a push is found: `git log --first-parent <remote>/<baseBranch>..refs/heads/<baseBranch>` with parents
// and subject; a merge commit "Merge branch '<branchPrefix><id>' ..." (what ravenseat merge writes) is one merged task, and the
// newest row is the tip whose health base-health.json records. The local remote ref (as of the last fetch) is the
// "last push"; a missing remote ref (first push) or any error gives no question (fails open).
//
// The checks (lib/gateEvidence.js, lib/pushBatch.js pushHolds): red holds the same plain push in every mode: the full
// gate, any other run or CI run on the tip, the base's newest check, and a check record that cannot be read. A missing
// full gate holds it only when a pre-push run is required (push.prepush). For the queue's agents the guard denies a command that names the gate evidence store or passes --evidence/--cwd to the gate runner, so a track cannot record its own evidence.
//
// push-check's verdict (PCV, FR-20, FEEDBACK #81): the same plain push asks (main session; an approval,
// so a deny in dontAsk and bypassPermissions) or is denied (any agent that reaches it) when push-check's verdict for the
// tip is BLOCKED or the guard cannot read one. tipState reads it through push-check's own functions on push-check's
// inputs; a first push (no remote branch) and an empty batch give no question. Two git calls more than the batch
// question, three or more in push mode threshold (the commits outside the queue).
// PUSH-PROVEN-SHA-1: `git push <remote> <full sha>:refs/heads/<baseBranch>` from the main session gets the verdict for that
// commit when it is on the local base and has a green proof of its own (baseCommit), so a merge during a CI run costs no
// second run. The owner's word, the secret scan and the fast-forward rule are the same, read on that commit.
// DP-5 (push.ciProof, off by default): a tip with no local full gate or delta proof may be proven by CI, through the
// same pushProof push-check reads: one `gh run list` with a 4 s limit, only for such a push and only while the setting
// is on. The one network call in this hook; a gh that is missing, logged out or slow is no proof, so the push asks
// (the main session) or is denied (an agent) exactly as without the setting.
//
// The secret precheck (config().secretScan, lib/secretScan.js): the same plain push of baseBranch by the orchestrator
// scans the added lines of `<remote>/<baseBranch>..<baseBranch>` (gitleaks when on PATH, else built-in patterns) and
// asks with file:line on a hit. A first push scans the branch. A scan that does not finish (over secretScan.maxBytes, a
// timeout, an error) asks too, and says so.
// Secret reads (lib/secretReads.js, guards.secretReads, roadmap 1c SEC-T): a guarded agent's cat/type/Get-Content/head/
// tail/less of a .env or key file, or a bare printenv/env/set/Get-ChildItem env:, is logged (default, allowed, one
// guard-log row with the rule only) or denied (block) with the hint to reference the variable instead.
// deployCommands: a command that starts with one of them gets "ask" (agents and the main session).
// The main tree's control files (lib/controlFiles.js, controlFiles.guard): a queue agent's shell line that writes the main
// tree's queue.config.json, .claude/, CLAUDE*.md, .git/hooks/, .git/config or the plugin's scripts, and a git config or git
// remote write, is denied. Every deny and ask is one row in the time log (lib/guardLog.js): guard, rule, agent, task.
// The main session's overrides (lib/approvalAsk.js, approvals.ask): merge with --allow-* or --force*, --i-understand,
// --by owner, surface/owner-log accept, helpers approve and a call to the board's API get "ask", Claude Code's own
// dialog, with the command, the task, the flags and the track tip in the reason. With approvals.ask off, the flags on a
// command the queueWork allow rules cover still ask while that group is on (PERM-12). In push mode "owner" every plain push
// of baseBranch by the main session asks too (lib/pushBatch.js ownerQuestion). In the permission modes
// dontAsk and bypassPermissions (the payload's permission_mode) such an ask is a deny with the way out instead.
// Away mode (AUTO-2, lib/awayMode.js: approvals.mode queue or night, or `ravenseat away on`): every main-session ask is
// a deny instead, and the exact line is queued as owner question ask-<n> for `ravenseat away apply --by owner`.
//
// What must stay out of git (H3 share, H4 privatePaths; lib/queueShare.js denyReason): the same push (and one of a
// push.allowBranches branch) is DENIED when its commits track a data folder file that is not shared, a file under a
// private path, or, while share is on, a shared file in a repo not known to be private (unless share.publicOk). The
// files come from one git call (`git log --name-only <remote>/<branch>..<branch>`, the branch on a first push), the
// visibility from the cache only (lib/repoVisibility.js, any age): never the network inside the hook's 30 s. This check
// fails CLOSED: a file list git cannot give (an error, more than the 256 MB buffer) is a deny with how to retry.
//
// No gates (lib/controls.js, push.controlsWarning): the same plain push asks when the project has no gates, with how many
// commits. Also on a first push, which is what a new user does. Never a deny. No CI config is no question here: push-check
// says it. `ravenseat controls dismiss` stops the question for this project (queue.json controlsDismissed). In Codex and
// Antigravity, where no person can answer it, a push the owner's word covers goes on with one line instead (ctx.noGates).
//
// Time (HOLE-1, HOOK-TIMEOUT): one 25 s budget for the whole run, under the hook's 30 s in hooks/hooks.json (10 s was
// too short on a machine loaded by gates: every timeout blocked a harmless call). git, gh and the secret scan each get
// only what is left, and a run that ran out says so in its answer (ask, or deny for a queue agent) instead of being
// killed; git answers are asked once per run. Every row the hook writes carries its run time (`ms`), and a run that
// decided nothing but was slow writes one guard-slow row (lib/guardLog.js recordSlow), so a slow guard shows in doctor
// and on the board. Test: lib/__tests__/pushGuardDeadline.test.ts.
//
// Test: lib/__tests__/pushGuard.test.ts (the logic). Smoke test of the hook itself:
//   echo '{"tool_input":{"command":"git push --force origin main"},"cwd":"."}' | node scripts/orchestrator/hook-push-guard.mjs
//   echo '{"agent_type":"track","tool_input":{"command":"curl https://x"},"cwd":"."}' | node scripts/orchestrator/hook-push-guard.mjs
// =============================================================

import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only), exit with no
// answer before any other module of ours loads, so a broken install cannot block calls in other projects.
try {
  if (globalThis.RAVENSEAT_HOOK_LIBRARY !== true && require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, so the full check below decides
}

/**
 * HOLE-1: one time budget for the whole hook run, below the 30 s timeout in hooks/hooks.json. Over that timeout Claude
 * Code kills the hook, and with `"onFailure": "block"` the call is refused with no reason the user can act on. Every
 * git call, gh (the CI proof) and the secret scan get only the time that is left, with a timeout, so a slow one is cut
 * off in time; when the budget runs out, the answer says so (budgetAnswer below) instead of the hook being killed.
 * Counted from the start of the node process (performance.timeOrigin), so node's own start is inside it.
 * QUEUE_PUSH_GUARD_BUDGET_MS (the tests) can only make it shorter. Under vitest (VITEST set) with no such value there is
 * no budget, as before HOLE-1: the many tests that start this hook on a busy gate machine take 8 to 12 s per run and
 * assert the full answer, not the time; only lib/__tests__/pushGuardDeadline.test.ts sets a budget and checks it.
 * HOOK-TIMEOUT: 25 s (was 8 s under a 10 s timeout), 5 s under the 30 s timeout for node's exit and Claude Code's own
 * overhead. Keep it below the timeout in hooks/hooks.json and settings.queue.json (hookFailMode.test.ts checks it).
 */
const BUDGET_MS = 25_000;
const budgetMs = (() => {
  const raw = process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
  const v = Number(raw);
  if (Number.isFinite(v) && v > 0) return Math.min(v, BUDGET_MS);
  return process.env.VITEST && !raw ? 600_000 : BUDGET_MS;
})();
const budgetEnd = (Number.isFinite(performance.timeOrigin) ? performance.timeOrigin : Date.now()) + budgetMs;
/** Whole milliseconds left of the budget (0 or less: spent). Whole: a child's `timeout` must be an integer. */
const budgetLeft = () => Math.floor(budgetEnd - Date.now());
/** The first step the budget ran out in ("the secret scan", "git log", ...), or null while it holds. */
let budgetOut = null;
const spent = (step) => {
  if (!budgetOut) budgetOut = step;
};

// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
// A module that does not load is an internal error too: it is kept and handled by failSafe below, not thrown.
// GT-M1: imported as a library (the tests set globalThis.RAVENSEAT_HOOK_LIBRARY before the import), the hook only
// exports its decision function (decideShell): no stdin, no exit, no gh. A real hook process never has the flag (only
// code in the same process can set it), so the default is always the full hook.
const AS_LIBRARY = globalThis.RAVENSEAT_HOOK_LIBRARY === true;
let loadError = null;
let config, dataFolder, HK;
try {
  if (!AS_LIBRARY && !require('./lib/projectRoot.js').queueActive()) process.exit(0);
  ({ config, dataFolder } = require('./lib/queueConfig.js'));
  // The hook payload in the core's names and the hook answers (lib/clients/claude/hookInput.js).
  HK = require('./lib/clients/index.js').clientFor().hooks;
} catch (e) {
  loadError = e;
}

/**
 * PUSHGUARD-LAZY-1: lib/pushGuard.js (the shell reading and the rules, with lib/shellCommands.js) loads on first use, so
 * a call with no command (Monitor) never loads it. Every shell line still reaches it: decideShell asks it whether the
 * agent is guarded before any rule. A load error throws where it is used, inside the stdin handler's try, so failSafe
 * gives the same answer as for a load error above (a forced push, a branch delete or --mirror denied).
 */
let pushGuardModule = null;
const PG = () => (pushGuardModule ??= require('./lib/pushGuard.js'));
const assess = (...a) => PG().assess(...a);
const readEnvironment = (...a) => PG().readEnvironment(...a);
const isGuardedAgent = (...a) => PG().isGuardedAgent(...a);
const isTrackAgent = (...a) => PG().isTrackAgent(...a);

// HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the DIALOG-1 shape check (hook-prompt-shape.mjs) and OWNER-FIRST / OWNER-ACK
// (hook-owner-first.mjs) run here, in this process, for every call this hook sees, instead of one node start each.
// Loaded apart from the push rules: a fold that does not load is one stderr line and those two checks give no decision
// (they failed open on their own too); the push rules and their fail-safe are not touched by it.
let fold = null;
try {
  fold = { ...(await import('./hook-prompt-shape.mjs')), ...(await import('./hook-owner-first.mjs')) };
} catch (e) {
  if (!AS_LIBRARY) process.stderr.write(`push-guard: the prompt-shape and owner-first checks did not load (${e?.message ?? e}); no decision from them\n`);
}

/**
 * HOOK-MERGE-1: the denials of the folded hooks for one payload (core names), in the order the old hooks were listed in
 * hooks.json: prompt shape, then owner-first. Each check fails open on its own (an error is no decision), as each old
 * hook did. The deny reason of each is the old hook's own text.
 * @returns {{ decision: 'deny', reason: string, rule: string, guard: string }[]}
 */
export function foldedDenies(p, o = {}) {
  const F = o.fold ?? fold;
  if (!F || !p) return [];
  const out = [];
  try {
    const d = F.promptShapeDeny(p, o.shape ?? {});
    if (d) out.push({ decision: 'deny', reason: d.reason, rule: d.rule, guard: 'prompt-shape' });
  } catch {
    // error-ignored: the shape check fails open, as hook-prompt-shape.mjs did
  }
  try {
    const d = F.ownerFirstDeny(p);
    if (d) out.push({ decision: 'deny', reason: d.reason, rule: d.rule, guard: 'owner-first' });
  } catch (e) {
    process.stderr.write(`hook-owner-first: ${e && e.message} (no decision)\n`);
  }
  return out;
}

/**
 * HOOK-MERGE-1: the push guard's answer (decideShell) together with the folded denials, as Claude Code combined the
 * separate hooks: any deny wins over an ask, a context line or no answer. A push guard deny keeps its rule and puts the
 * other reasons after its own; otherwise the first folded deny is the answer, its rule and guard on the row.
 */
export function withFolded(r, denies) {
  if (!denies.length) return r;
  const reasons = denies.map((d) => d.reason);
  if (r.decision === 'deny') return { ...r, reason: [r.reason, ...reasons].join('\n') };
  const [first] = denies;
  return { ...r, decision: 'deny', reason: reasons.join('\n'), rule: first.rule, guard: first.guard, pkg: null, plain: false };
}

/**
 * The internal-error path: a line on stderr, a deny for an irreversible push (lib/pushGuardFallback.js), otherwise no
 * decision. Never throws: if even the fallback fails, the command goes on as before.
 */
function failSafe(stdin, error) {
  process.stderr.write(`push-guard: internal error (${error?.message ?? error})\n`);
  try {
    // Never through the client registry (lib/clients/index.js): the registry may be what broke, and a push guard must
    // not get weaker for it. The hook reader (lib/clients/claude/hookInput.js) has no requires of its own, so it is
    // loaded directly; if even that fails, the payload is read and the answer built here, as before 0w W2c.
    let HK = null;
    try {
      HK = require('./lib/clients/claude/hookInput.js');
    } catch {
      // no reader: the raw fallback below
    }
    const payload = read(stdin);
    const command = HK ? HK.read(payload)?.tool.input?.command : payload?.tool_input?.command;
    const answer = require('./lib/pushGuardFallback.js').fallbackAnswer(command, error);
    if (answer) {
      const reason = `push-guard: ${answer.reason}`;
      const out = HK
        ? HK.decision('PreToolUse', answer.decision, reason)
        : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: answer.decision, permissionDecisionReason: reason } };
      return void writeThenExit(JSON.stringify(out));
    }
  } catch {
    // the fallback itself failed: no decision
  }
  process.exit(0);
}

/**
 * U3 (audit 12.12 P1-1): the answer, then the exit once it is written. A piped stdout on Windows is written
 * asynchronously, and process.exit right after write() could cut the decision off; with onFailure "block" a cut answer
 * blocks the call. exitCode is set first, and the exit waits for the write callback (also on a write error).
 */
function writeThenExit(text) {
  process.exitCode = 0;
  try {
    process.stdout.write(text, () => process.exit(0));
  } catch {
    process.exit(0);
  }
}

function read(stdin) {
  try {
    return JSON.parse(stdin || '{}');
  } catch {
    return null;
  }
}

/**
 * DP-5: the gh runner for the CI proof (push.ciProof, off by default), made before stdin is read since loading it is
 * async. null while the setting is off, so an ordinary hook run loads nothing more. The real gh through cli/ghRun.mjs
 * with a 4 s limit (the hook has a 25 s budget; a gh that does not answer is no proof, so the push asks or is denied as without
 * it). QUEUE_CI_GH (the tests, as for the CI watch and gates.mjs): the stand-in module runs as a child process
 * (`node <module> <gh args>`, printing gh's output) through the same ghSpawn and 4 s limit, so a stand-in that hangs is
 * cut off as gh would be (dp5 fix round 1 L3). Asked only from pushProof, only for a plain push of the base whose tip
 * has no local full gate or delta proof.
 */
let ciGh = null;
try {
  const k = loadError || AS_LIBRARY ? null : config();
  // The same test as lib/ciWatch.js ciProofSetup (on only when exactly true), without loading that module on every
  // hook run; pushProof reads the full setup again before it asks gh.
  if (k?.push?.ciProof === true) {
    const { ghSpawn } = await import('./cli/ghRun.mjs');
    const stand = process.env.QUEUE_CI_GH ? path.resolve(process.env.QUEUE_CI_GH) : null;
    // HOLE-1: 4 s at most, never more than is left of the budget; none left is a gh that timed out (no proof).
    ciGh = (args) => {
      const t = Math.min(4000, budgetLeft());
      const r =
        t <= 0
          ? { missing: false, code: null, out: '', err: '', timedOut: true }
          : stand
            ? ghSpawn([stand, ...args], { cwd: k.root, timeoutMs: t, bin: process.execPath })
            : ghSpawn(args, { cwd: k.root, timeoutMs: t });
      if (r.timedOut && budgetLeft() <= 0) spent('gh (the CI proof)');
      return r;
    };
  }
} catch {
  ciGh = null; // error-ignored: no CI proof, so the push is judged as without the setting
}

/** Is commit `sha` on the history of `ref`? False on any failure. */
const isOn = (cwd, sha, ref, readGit = git) => readGit(cwd, ['merge-base', '--is-ancestor', sha, ref]) !== null;

/**
 * PUSH-PROVEN-SHA-1 (FR-223): the commit a push of the base sends when that is not the base by name: a full commit sha on
 * the local base, to the configured remote, in a push that is all the line holds. Else null, and the push is judged as
 * before. A merge can move the base past the commit whose CI proof ran; push-check can judge that commit (`--to <sha>`),
 * and so can the guard. Only 40 lower-case hex: git push resolves any other name its own way, and it sends a ref named like
 * the sha before the commit, so such a ref gives null too. That is read before the line runs, so nothing else may run in
 * it (fix round 1: `git tag <sha> <other> && git push …` made the ref after the read). `sent`: lib/pushGuard.js assess.
 * PUSH-DOCS-1: in push mode owner the commit that was named is judged, not the local base: it may also be one on top of
 * the remote base branch, and be named by a short sha, HEAD or a local branch, when nothing else has that name.
 */
function baseCommit(cwd, k, sent, readGit = git) {
  const src = sent?.otherSource;
  if (typeof src !== 'string' || !/^\w[\w./-]*$/.test(src)) return null;
  if (sent.alone?.src !== src || sent.alone.remote !== (k.remote || 'origin')) return null;
  const owner = require('./lib/pushBatch.js').ownerAskOn(k);
  const bySha = /^[0-9a-f]{40}$/.test(src) || (owner && (src === 'HEAD' || /^[0-9a-f]{7,39}$/.test(src)));
  if (!bySha && !owner) return null;
  const refs = readGit(cwd, ['for-each-ref', '--format=%(refname)', ...['', 'heads/', 'tags/', 'remotes/'].map((x) => `refs/${x}${src}`), ...(src.startsWith('refs/') ? [src] : [])]);
  const branch = `refs/heads/${src.replace(/^refs\/heads\//, '')}`;
  if (bySha ? refs !== '' : refs !== branch) return null;
  const sha = readGit(cwd, ['rev-parse', '-q', '--verify', `${bySha ? src : branch}^{commit}`]);
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || (bySha && src !== 'HEAD' && !sha.startsWith(src))) return null;
  if (isOn(cwd, sha, `refs/heads/${k.baseBranch}`, readGit)) return sha;
  return owner && isOn(cwd, `refs/remotes/${k.remote || 'origin'}/${k.baseBranch}`, sha, readGit) ? sha : null;
}

const tipMemo = new Map();
/**
 * The state of the base tip for the push questions, read once per hook run: the batch, the push proof, and push-check's
 * verdict for the tip from push-check's own functions (lib/pushBatch.js batchVerdict, blockedTexts and pushHolds,
 * lib/gateEvidence.js pushProof), on the same inputs push-check reads: the first-parent line of
 * <remote>/<base>..<base>, base-health.json, the gate evidence, the commits the remote has that the base does not, and in push mode threshold and per-merge the commits outside the queue (lib/queueGit.js classify). The source is the local
 * base branch, as in push-check, or `sha` (baseCommit above), as in `push-check --to <sha>`; pushVerdict below gives no
 * verdict to a push that sends anything else.
 * { first: true } when the remote branch does not exist (a first push: push-check has nothing to compare with either);
 * { error } when the guard could not read it. The last argument is the tests' seam: gh, the data folder and the memo.
 */
function tipState(cwd, k, sha = null, { gh = ciGh, folder = dataFolder, memo = tipMemo, agent = false } = {}) {
  const key = `${sha ?? ''}${agent ? ' agent' : ''}`;
  if (memo.has(key)) return memo.get(key);
  const state = (() => {
    try {
      const PB = require('./lib/pushBatch.js');
      const run = (args) => git(cwd, args);
      const fromRef = `refs/remotes/${k.remote}/${k.baseBranch}`;
      const toRef = sha ?? `refs/heads/${k.baseBranch}`;
      if (!git(cwd, ['rev-parse', '-q', '--verify', fromRef])) {
        // No remote branch, or git could not run at all: only the first is a first push.
        return git(cwd, ['rev-parse', '--git-dir']) ? { first: true } : { error: 'git could not run' };
      }
      const setup = PB.pushSetup(k);
      const batch = PB.readBatch(run, { from: fromRef, to: toRef, prefix: k.branchPrefix, withCommits: false });
      if (!batch) return { error: `git could not read ${k.remote}/${k.baseBranch}..${k.baseBranch}` };
      if (batch.firstParent === 0) return { batch, setup, verdict: { verdict: 'NOTHING', reason: 'nothing to push' } };
      const BH = require('./lib/baseHealth.js');
      const checks = BH.readState(path.join(folder(), 'base-health.json'));
      const health = BH.ciPushBlockIn(folder()) ? 'red' : BH.verdict(checks, batch.tip);
      // The full gate on exactly the tip being pushed, from the trusted gate evidence (lib/gateEvidence.js), or DP-1's
      // delta proof (pushProof, the same verdict push-check reads; git only when the tip has no full entry), or DP-5's
      // CI proof (push.ciProof; gh only when neither holds).
      const proof = require('./lib/gateEvidence.js').pushProof({ folder: folder(), sha: batch.tip, cfg: k, git: run, gh });
      const back = git(cwd, ['rev-list', '--count', `${toRef}..${fromRef}`]);
      const behind = back == null || back === '' ? NaN : Number(back);
      if (!Number.isFinite(behind)) return { error: `git could not count ${k.baseBranch}..${k.remote}/${k.baseBranch}` };
      // External commits do not stop in mode owner (PB.blockedTexts), so they are not read there. In per-merge only those
      // no gated merge on top takes along (lib/autoPush.js heldExternal), as in push-check and the background push.
      let external = 0;
      let externalWhy = null;
      if (setup.mode !== 'owner') {
        const G = require('./lib/queueGit.js');
        const raw = G.readFirstParents(run, { from: fromRef, to: toRef });
        if (raw == null) return { error: `git could not read the commits of ${k.remote}/${k.baseBranch}..${k.baseBranch}` };
        const commits = G.classify(run, raw, { from: fromRef });
        if (setup.mode === 'per-merge') ({ held: external, why: externalWhy } = require('./lib/autoPush.js').heldExternal(commits, checks, k));
        else external = commits.filter((c) => c.source === 'external').length;
      }
      const blocked = [...PB.blockedTexts({ external, externalWhy, behind, from: `${k.remote}/${k.baseBranch}`, to: sha ? sha.slice(0, 7) : k.baseBranch, mode: setup.mode }), ...require('./lib/prepushEvidence.js').blockedTexts({ cfg: k, folder: folder(), sha: batch.tip, proof, agent }), ...PB.pushHolds({ cfg: k, folder: folder(), tip: batch.tip, proof })];
      // rf1: a red full run's failing test files, as push-check names them.
      const verdict = PB.batchVerdict({ batch, setup, health, fullGate: proof.verdict, blocked, deltaBase: proof.deltaBase ?? null, failing: proof.failing ?? null, ciProof: PB.ciProofOn(k), docsBase: proof.docsOnly ? proof.base : null, agent });
      const prepush = require('./lib/prepushEvidence.js').check({ cfg: k, folder: folder(), sha: batch.tip, proof, agent });
      return { batch, setup, proof, prepush, verdict, behind };
    } catch (e) {
      return { error: `the check failed: ${e?.message ?? e}` };
    }
  })();
  memo.set(key, state);
  return state;
}

/**
 * PCV: the reason when push-check's verdict for the tip is BLOCKED or could not be read (lib/pushGuard.js
 * pushVerdictReason), else null. An empty batch gives none, and so does a first push from the main session.
 * Fix round 1 (the verdict is read before the line runs): no verdict when `info.movesRef` names a command earlier in
 * the line that moves a ref (M2), when a base target's source is not the base by name (M1; fix round 2:
 * `info.otherSource` from lib/pushGuard.js assess, by name only, since git push resolves a name its own way), when an
 * agent runs anything but a read before the push (fix round 2: `info.runsFirst`), or, for an agent, when the remote
 * tracking ref is missing, which an agent could have deleted itself (M3).
 * PUSH-PROVEN-SHA-1: in the main session a commit on the local base named by its full sha (baseCommit) gets the verdict
 * for that commit. It must have a green proof of its own (a missing one passes for the base's tip, never here) and
 * something the remote lacks; anything else gives no verdict, as before. `seams`: tipState's, for the tests.
 * PUSH-DOCS-1, push mode owner in the main session: a missing proof holds nothing, also for a named commit; `info.tell`
 * gets the one line that says so. A red check, with the remote not ahead, goes to `info.red` ({ tip, reason }), which says
 * whether the owner has said yes to it.
 */
export function pushVerdict(cwd, k, info = {}, main = true, seams = {}) {
  const PG = require('./lib/pushGuard.js');
  const base = k.baseBranch;
  const cli = require('./lib/projectRoot.js').cliCommand();
  const sha = main ? baseCommit(cwd, k, info) : null;
  const owner = main && require('./lib/pushBatch.js').ownerAskOn(k);
  const none = (why) => PG.pushVerdictReason({ verdict: null, tip: sha, base, cli, why, to: sha });
  if (info.movesRef)
    return none(`\`${info.movesRef}\` earlier in the same line moves a ref, so the tip read now is not the one that goes out; run it on its own first`);
  if (info.runsFirst)
    return none(`\`${info.runsFirst}\` runs earlier in the same line, and an agent pushes ${base} only alone or after read-only commands`);
  if (info.otherSource && !sha)
    return none(`the push sends ${info.otherSource}, not ${base} itself; ${owner ? `a commit on the local ${base} or on top of ${k.remote}/${base} goes by its sha or its branch, in a push alone on its line` : main ? `a commit on the local ${base} goes by its full 40-character sha, in a push alone on its line, when it has a green proof` : `an agent pushes ${base} by name only`}`);
  const s = tipState(cwd, k, sha, { ...seams, agent: !main });
  if (s.first && sha) return none(`there is no ${k.remote}/${base} tracking ref to compare with`);
  if (s.first) return main ? null : none(`there is no ${k.remote}/${base} tracking ref to compare with, and an agent never makes a first push`);
  if (sha && s.verdict?.verdict === 'NOTHING') return none(`it has nothing that ${k.remote}/${base} does not have`);
  if (owner && !s.error) {
    const tip = s.batch.tip;
    if (s.verdict.verdict === 'BLOCKED' && s.behind === 0 && info.red?.({ tip, reason: s.verdict.reason }) === true) return null;
    if (s.verdict.verdict !== 'BLOCKED' && s.proof?.verdict === 'missing') info.tell?.(`No green full gate or CI run is recorded for ${tip.slice(0, 7)}.`);
    else if (s.verdict.verdict !== 'BLOCKED' && ['missing', 'stale'].includes(s.prepush?.state)) info.tell?.(`No pre-push run is recorded for ${tip.slice(0, 7)}.`);
  } else if (sha && !s.error && s.verdict?.verdict !== 'BLOCKED' && s.proof?.verdict !== 'green')
    return none(`a commit pushed by its sha needs a green proof of its own, and it has no green proof${s.proof?.ciWhy ? `: ${s.proof.ciWhy}` : ''}`);
  return PG.pushVerdictReason({
    verdict: s.error ? null : s.verdict,
    tip: s.batch?.tip ?? sha,
    base,
    cli,
    why: s.error ?? null,
    to: sha,
  });
}

/**
 * FR-19: the commit of tag `name` when it is a tag (and no branch has that name, which git would push instead or refuse
 * as ambiguous) and that commit is already on <remote>/<baseBranch>, else null. Three git calls at most, only for a
 * push of a name that is not the base branch. Any failure: null (the deny stays).
 */
function tagOnBase(cwd, k, name) {
  const tag = String(name ?? '');
  if (!tag || tag.startsWith('-') || /[\s~^:?*[\\]|\.\.|@\{/.test(tag)) return null;
  if (git(cwd, ['rev-parse', '-q', '--verify', `refs/heads/${tag}`])) return null;
  const sha = git(cwd, ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
  if (!sha) return null;
  return isOn(cwd, sha, `refs/remotes/${k.remote}/${k.baseBranch}`) ? sha : null;
}

/**
 * The batch size question for a plain push of baseBranch in mode threshold (lib/pushBatch.js guardQuestion), or null.
 * Any error: null (pushVerdict asks then). A BLOCKED verdict comes alone: it already holds the push. `sent`: baseCommit.
 */
export function batchQuestion(cwd, k, sent = null, seams = {}) {
  try {
    const { batch, setup, proof, verdict } = tipState(cwd, k, baseCommit(cwd, k, sent), seams);
    if (verdict?.verdict !== 'NOT_YET') return null;
    // RP-1 (FR-52): a repair proof (a red full run fixed by a tests/docs-only change) says so in the question's words.
    const proofText = proof.repaired?.line ? `${proof.repaired.line} (${proof.text})` : proof.text;
    return require('./lib/pushBatch.js').guardQuestion({ batch, setup, proofText });
  } catch {
    return null;
  }
}

/**
 * The owner-mode question for a plain push of baseBranch (lib/pushBatch.js ownerQuestion, push.mode owner), or null.
 * One git call for the batch and one for the tip. An error in the counting still asks, with what is known: in owner
 * mode the question is the rule.
 * PUSH-CHAT-1 (push.chatWord, on by default): the question is skipped when the owner's own "push" in the chat
 * (`chat.transcript`) still counts (lib/pushBatch.js chatWordCheck: the owner's newest line holds "push", or
 * `chat.reading`, the push line's reading comment, names every owner line after it; under 24 h, not spent by a green CI;
 * intent is the model's call); `chat.said` then gets the one line to show and the `commit` that records the use, which the
 * caller runs only when the push goes on (no other question or deny). Anything it cannot read asks as before, with the reason appended.
 * TAG-YES-1: with `chat.command` (the push line), the owner's yes to a question that named this push counts as the word
 * for this tip, once (lib/pushBatch.js pushYesCheck).
 * PUSH-DOCS-1: a word that counts and is about another branch, or does not name a commit that is not on the local base
 * (lib/pushBatch.js baseWordWhy), does not count for this push.
 * PUSHQ-SEAM-1: `readGit(cwd, args)` is the git seam (default: this hook's memoized git), so a test runs the function
 * with a fake git instead of pinning its source text.
 * PUSH-PROVEN-SHA-1: with `chat.sent` a commit on the base (baseCommit), the question names that commit and the word's
 * use is recorded on it, so a green CI there spends the word.
 */
export function ownerPushQuestion(cwd, k, chat = {}, readGit = git) {
  const PB = require('./lib/pushBatch.js');
  if (!PB.ownerAskOn(k)) return null;
  const commit = baseCommit(cwd, k, chat.sent, readGit);
  const head = commit ?? `refs/heads/${k.baseBranch}`;
  let batch = null;
  try {
    batch = PB.readBatch((args) => readGit(cwd, args), {
      from: `refs/remotes/${k.remote}/${k.baseBranch}`,
      to: head,
      prefix: k.branchPrefix,
      withCommits: false,
    });
  } catch {
    batch = null; // asked without the count
  }
  const tip = readGit(cwd, ['rev-parse', '-q', '--verify', head]);
  const question = PB.ownerQuestion({ cfg: k, batch, base: k.baseBranch, tip });
  if (!question || !PB.chatWordOn(k)) return question;
  let folder = null;
  let timeLog = null;
  try {
    folder = typeof chat.folderOf === 'function' ? chat.folderOf() : null;
    timeLog = require('./lib/queueConfig.js').timeLog(process.env, k);
  } catch {
    folder = folder ?? null; // error-ignored: no folder, so chatWordCheck asks
  }
  const cli = require('./lib/projectRoot.js').cliCommand();
  const word = PB.chatWordCheck({ cfg: k, transcript: chat.transcript ?? null, folder, tip, timeLog, cli, reading: chat.reading ?? null });
  // PUSH-CHAT-2 (cicd-RV89): no intent sentence here, on purpose: the word did not count, so this push is asked as
  // before and nothing is recorded; only a counted word's line (pushBatch.js chatWordLine) carries the intent sentence.
  // PUSH-WORD-HOLD-1: `held` gets what would let the word count ({ reading, waiting }; a null reading: only a new word) and why it did not,
  // `named` the owner lines after it that this push named as read.
  const other = word.skip ? PB.baseWordWhy({ said: word.said, base: k.baseBranch, remote: k.remote || 'origin', src: commit && chat.sent.otherSource, tip, git: (args) => readGit(cwd, args) }) : null;
  if (!word.skip || other) {
    // TAG-YES-1: the owner's yes to the one question that names this push counts as the word, for this tip, once.
    const yes = PB.pushYesCheck({ cfg: k, transcript: chat.transcript ?? null, folderOf: () => folder, command: chat.command ?? '', kind: 'base', name: k.baseBranch, tip, git: (args) => readGit(cwd, args) });
    if (yes.ok && typeof chat.said === 'function') {
      chat.said(yes.line, yes.commit, `${question} (Your yes did not count: its use could not be recorded.)`);
      return null;
    }
    const why = `(Your chat "push" did not count: ${other ?? word.why}.)${yes.why ? ` (Nor did your answer: ${yes.why}.)` : ''}`;
    chat.held?.({ reading: word.reading ?? null, waiting: word.waiting === true, ask: yes.ask === true, why, spend: word.spend ?? null });
    return `${question} ${why}`;
  }
  if (word.read) chat.named?.(word.read);
  // Fix round 3: with no way to record the use, the question stays (fail closed).
  if (typeof chat.said !== 'function') return question;
  chat.said(word.line, word.commit, `${question} (Your chat "push" did not count: its use could not be recorded.)`);
  return null;
}

/**
 * HF2-PUSH A1: the commit a push to `branch` sends, as a ref git log can read: refs/heads/<branch> when the refspec's
 * source is that branch (or none is named), else the source resolved to its commit sha (`git push origin
 * <sha>:refs/heads/batch/x`, `main:batch/x`, `HEAD:batch/x`). null when git cannot resolve the source to a commit, or it
 * starts with a dash (never passed to git as an option): the callers fail closed on null.
 */
function pushedRef(cwd, branch, src) {
  if (!src || src === branch || src === `refs/heads/${branch}`) return `refs/heads/${branch}`;
  if (typeof src !== 'string' || src.startsWith('-')) return null;
  const sha = git(cwd, ['rev-parse', '-q', '--verify', `${src}^{commit}`]);
  return typeof sha === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) ? sha : null;
}

/**
 * HF2-PUSH A1: is the CI proof usable (push.ciProof exactly true and push.ciProofWorkflows not empty)? The same test as
 * lib/pushBatch.js ciProofOn (lib/ciWatch.js ciProofSetup), without loading those modules on every hook run.
 */
function proofOn(k) {
  const own = k?.push;
  return own?.ciProof === true && Array.isArray(own.ciProofWorkflows) && own.ciProofWorkflows.some((w) => typeof w === 'string' && w.trim() !== '');
}

/**
 * PUSH-WORD-HOLD-1: a secret question the owner has answered in the chat (lib/pushBatch.js secretYesCheck: this exact tip
 * and these exact findings) is null, and `chat.passed` gets the line that says so; else the question stands and
 * `chat.held` gets its code, all it found and what the reading must name (lib/pushBatch.js pushReadingWay). Findings too
 * many to show get no code, so no yes covers one the owner was not shown. No `chat` (a subagent), or anything unread: the
 * question.
 */
function answeredSecret(cwd, k, question, result, source, chat, readGit) {
  if (!question || !chat) return question;
  try {
    const tip = readGit(cwd, ['rev-parse', '-q', '--verify', `${source}^{commit}`]);
    if (!tip) return question;
    const SS = require('./lib/secretScan.js');
    const PB = require('./lib/pushBatch.js');
    const found = SS.holdFound(result);
    if (found === null) {
      chat.held?.({ code: null, found: null, named: null, answered: false });
      return question;
    }
    const code = SS.holdCode(result, tip);
    const yes = PB.secretYesCheck({ transcript: chat.transcript ?? null, code, reading: chat.reading ?? null });
    if (!yes.ok) {
      chat.held?.({ code, found, named: yes.named, answered: yes.answered, waiting: yes.waiting === true });
      return question;
    }
    // PUSH-AUTO-SECRET-1: in push mode per-merge the accepted yes is kept, so the background push can read it. Only the
    // yes to the push that one makes: the base branch, on its remote named on the line (chat.autoPush). The answers kept
    // before this run are gone already (decideShell).
    if (chat.autoPush && PB.recordSecretYes({ cfg: k, folderOf: chat.folderOf, result, tip }))
      chat.kept?.('The answer is kept for the background push until the next git push command in this chat; if the owner takes it back, run the same push without the reading, which removes it.');
    chat.passed?.(`The secret check held commit ${tip.slice(0, 7)} (${code}), and this push goes on by the owner's own chat line after that hold: ${yes.said}. What it had found: ${found}.`, yes.named);
    return null;
  } catch {
    return question; // error-ignored: the yes could not be read, so the question stands (fail closed)
  }
}

/** The flags a push may have beside its dry run flag in dryPushLine: none takes a value or takes the dry run back. */
const DRY_PUSH_FLAGS = new Set(['--dry-run', '-n', '-u', '--set-upstream', '-v', '--verbose', '-q', '--quiet', '--porcelain', '--progress', '--no-verify', '--tags', '--follow-tags', '2>&1']);

/**
 * Does the line push nothing: every command on it a `git push` with --dry-run or -n, or one that only shows its output (a
 * `cd` too)? What this does not read plainly (another flag, a variable, another command) is no dry run, so its use of the
 * owner's word is recorded.
 */
function dryPushLine(command, powershell) {
  const SC = require('./lib/shellCommands.js');
  let pushes = 0;
  const reads = SC.commandList(command, 0, { powershell }).commands.every((c) => {
    if (/^(?:cd|head|tail|grep|wc)$/.test(SC.commandWord(c.t[c.i0]))) return true;
    const g = SC.gitInvocation(c.t, c.i0);
    if (g?.sub !== 'push' || !g.args.some((a) => a === '--dry-run' || a === '-n')) return false;
    pushes += 1;
    return g.args.every((a) => DRY_PUSH_FLAGS.has(a) || /^[\w./:@~^][\w./:@~^-]*$/.test(a));
  });
  return reads && pushes > 0;
}

/**
 * The secret precheck question for a plain push of baseBranch (lib/secretScan.js), or null. Any error: null. `chat`:
 * answeredSecret above (the main session only). `readGit` and `scan` are the seams the tests run it with.
 */
export function secretQuestion(cwd, k, branch = k.baseBranch, src = null, chat = null, { readGit = git, scan = null } = {}) {
  try {
    if (k.secretScan?.enabled === false) return null;
    const SS = require('./lib/secretScan.js');
    // HF2-PUSH A1: the scan reads what the push sends (its refspec source); a source git cannot read is an unfinished
    // scan, so the push asks, as for any scan that could not run.
    const source = pushedRef(cwd, branch, src);
    if (!source) return SS.question({ hits: [], scanner: 'none', incomplete: `git cannot read ${src}, the commit this push sends` });
    // HOLE-1: the scan's own deadline (DEADLINE_MS) and never more than is left of the hook's budget.
    const result = (scan ?? SS.scanPush)({ cwd, remote: k.remote, branch, source, setup: k.secretScan, deadlineMs: Math.max(0, budgetLeft()) });
    if (result?.incomplete && budgetLeft() <= 0) spent('the secret scan');
    return answeredSecret(cwd, k, SS.question(result), result, source, chat, readGit);
  } catch {
    return null;
  }
}

/**
 * The deny for a push of `branch` whose commits track what must stay out of git (lib/queueShare.js denyReason), or null.
 * A check that could not run (git failed, an output over the buffer, an error in the check) is a deny too, never
 * "nothing to deny" (ARK-1 T2): unlike the questions, this push would carry the file away for good. An empty list of
 * private paths with share off still checks the data folder, which is ignored by default and so only reaches a commit by
 * `git add -f` or a missing .gitignore.
 */
function trackingDeny(cwd, k, branch, src = null, pushRemote = null) {
  const shown = src && src !== branch && src !== `refs/heads/${branch}` ? src : branch;
  const unread = (why) =>
    `The push guard could not check the files the commits of ${branch} carry (${why}), so it cannot rule out a private ` +
    'path or a queue data file. Nothing was pushed. Try again; if it keeps happening, look at ' +
    `git log --name-only ${shown} and push a shorter range at a time.`;
  try {
    // HF2-PUSH A1: the commits come from the push's source (a sha, a local ref, HEAD), not from a local branch named like
    // the target: `git push origin <sha>:refs/heads/batch/x` has no local batch/x. A source git cannot read still denies.
    const head = pushedRef(cwd, branch, src);
    if (!head) return unread(`git could not read ${src}, the commit this push sends`);
    const remote = `refs/remotes/${k.remote}/${branch}`;
    // A target the remote does not have yet: every commit the remote has none of (`--not --remotes=<remote>`), when the
    // line pushes to the configured remote. Another remote, or none named, keeps the whole history (fails closed).
    const revs = git(cwd, ['rev-parse', '-q', '--verify', remote])
      ? [`${remote}..${head}`]
      : pushRemote && pushRemote === k.remote
        ? [head, '--not', `--remotes=${k.remote}`]
        : [head];
    // HOLE-1: the time left of the budget; out of time is a deny like any other unread list (fails closed).
    const t = budgetLeft();
    if (t <= 0) {
      spent('git log --name-only');
      return unread('the push guard ran out of time');
    }
    // core.quotepath off: a path with a space or a non-ASCII letter comes back as it is, not quoted (HF-6). -z: a name
    // with a quote, a backslash or a control character is C-quoted even then ("secret/a\"b"), which no private path
    // matched; NUL-separated names come back exactly as they are (Test-speed-RV1).
    const r = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', 'log', '-z', '--format=', '--name-only', '--diff-filter=ACMR', ...revs, '--'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      timeout: t,
    });
    if (r.error?.code === 'ETIMEDOUT') {
      spent('git log --name-only');
      return unread('the push guard ran out of time');
    }
    if (r.error) return unread(/ENOBUFS|maxBuffer/i.test(`${r.error.code ?? ''} ${r.error.message}`) ? 'the list is too long' : 'git could not run');
    if (r.status !== 0) return unread('git could not read the commits');
    // With -z git ends each name with NUL; the newline it puts between commits leads the next commit's first name.
    const files = [...new Set(String(r.stdout ?? '').split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean))];
    const cache = require('./lib/repoVisibility.js').readCache(dataFolder(), { any: true });
    return require('./lib/queueShare.js').denyReason({ files, cfg: k, cache });
  } catch (e) {
    return unread(`the check failed: ${e?.message ?? e}`);
  }
}

/**
 * The question for a push from a project with no gates (lib/controls.js), or null. Any error: null. No CI config is not
 * asked about here (PUSH-HOLDS-CUT-1): setup, doctor and push-check say it. `readGit`: the seam the tests run it with.
 */
export function controlsQuestion(cwd, k, sent = null, readGit = git) {
  try {
    if (k.push?.controlsWarning === false || require('./lib/guidance.js').readQuiet(dataFolder())) return null;
    const C = require('./lib/controls.js');
    if (C.hasGates(k)) return null;
    // Dismissed for this project (`ravenseat controls dismiss`) while the gates were missing: quiet.
    if (C.covers(C.readDismissal(dataFolder()), ['no gates'])) return null;
    const head = baseCommit(cwd, k, sent, readGit) ?? `refs/heads/${k.baseBranch}`;
    const remote = `refs/remotes/${k.remote}/${k.baseBranch}`;
    // A first push has no remote ref: everything on the branch goes.
    const range = readGit(cwd, ['rev-parse', '-q', '--verify', remote]) ? `${remote}..${head}` : head;
    return C.question({ commits: Number(readGit(cwd, ['rev-list', '--count', range])) || 0, cli: require('./lib/projectRoot.js').cliCommand() });
  } catch {
    return null;
  }
}

/** The large buffer the rest of the queue uses (lib/queueGit.js): the 1 MB default turned a long history into null. */
const GIT_MAX_BUFFER = 256 * 1024 * 1024;
/** git's answers in this hook run (git below). */
const gitMemo = new Map();

/**
 * git's trimmed output, or null on any failure (also an output over GIT_MAX_BUFFER). The questions use it and fail open.
 * Paths printed plainly (core.quotepath off), as push-check's git does (lib/queueGit.js makeGit; dp1 r1 #6).
 */
function git(cwd, args) {
  // HOLE-1: every call here is a read, so one run asks git each question once (tipState, the owner question, the
  // controls question and the tracking check read the same refs); the answer is the state when the hook started.
  const key = JSON.stringify([cwd, args]);
  if (gitMemo.has(key)) return gitMemo.get(key);
  const t = budgetLeft();
  if (t <= 0) {
    spent(`git ${args[0]}`);
    return null;
  }
  // AUD-B3-7 (C1): the branch from the HEAD file, without a git spawn; any case it is not sure of asks git as before.
  if (args.length === 3 && args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') {
    const fast = require('./lib/gitHead.js').headBranch(cwd);
    if (fast !== undefined) {
      gitMemo.set(key, fast);
      return fast;
    }
  }
  let out = null;
  try {
    out = execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: GIT_MAX_BUFFER,
      timeout: t,
      windowsHide: true,
    }).trim();
  } catch (e) {
    // Cut off by the budget: no answer, and not remembered (a failure of git itself is an answer).
    if (e?.code === 'ETIMEDOUT' || budgetLeft() <= 0) {
      spent(`git ${args[0]}`);
      return null;
    }
    out = null;
  }
  gitMemo.set(key, out);
  return out;
}

/** RELEASE-YES-1: the commit of tag `name` on the project's remote, asked over the network inside this run's budget, or null. */
function remoteTag(k, name) {
  const timeout = Math.min(10_000, budgetLeft());
  const sha = require('./lib/pushBatch.js').remoteTagCommit(k.remote || 'origin', name, { exec: execFileSync, cwd: k.root, timeout });
  if (sha === null && budgetLeft() <= 0) spent('git ls-remote');
  return sha;
}

/**
 * A line that can hold an override of the main session (lib/approvalAsk.js): a cheap test before the reading, so an
 * ordinary command costs nothing more. A false hit only means the line is read.
 */
// --post: a GitHub write (issues report, pr, release-notes; lib/approvalAsk.js rule outbound-github).
// --key-file and settings set (PERM-6) were missing, so both rules in lib/approvalAsk.js were never reached (audit P0-4).
const OVERRIDE_SHAPED = /--allow-|--force|--i-understand|--(?:set-)?by\b|\baccept\b|\bapprove\b|\/api\/|x-queue-key|--post\b|--apply-recommended\b|--key-file\b|\bsettings\s+set\b/i;
// A permission grant (PERM-6) still asks with approvals.ask off (approvalAsk.js ASK-OFF), so it is read on either way.
const GRANT_SHAPED = /\bsettings\s+set\s+\S*permissions\./i;
// PLUGIN-PUSH-1: a line that can give a plugin a push past the rules (approval/calls.js pluginPowerOf); it asks with
// approvals.ask off too. Read without quotes and escapes, as canHit does. The words may stand anywhere: an option can come
// before add or update, and xargs or a brace list puts them together (approval/findings.js powerUnread).
const POWER_SHAPED = [/ravenseat|queue/i, /--may|plugins|hooks/i, /--ma|add|update|enable|pair|[$({*?[]/i];
const powerShaped = (command) => {
  const text = command.replace(/["'\\`^]/g, '');
  return POWER_SHAPED.every((re) => re.test(text));
};

/**
 * PERM-12: the Permission prompts group queueWork in force (lib/approvalAsk.js queueWorkOn), from the config and
 * queue.json (lib/hookQueueRead.js, the hooks' cached read). No data folder or no readable queue.json: the config alone.
 * EX-S18: also the rules Ravenseat wrote (the data folder's permissions-managed.json, lib/permissionSync.js recordFile),
 * so a switch turned off by hand without a sync, while its allow rules are still in place, keeps the ask. A missing
 * record adds nothing; a record that cannot be read or parsed answers true.
 * Any other error answers true, so the override asks (fail closed: an extra question, never a pass).
 * `aa` (tests): the approvalAsk module to use.
 */
export function queueWorkInForce(k, c, aa = null) {
  try {
    let queue = null;
    let folder = null;
    try {
      folder = c.dataFolder();
      queue = require('./lib/hookQueueRead.js').queueOf(folder);
    } catch {
      queue = null; // error-ignored: no data folder; the config's switches alone
    }
    let record = null;
    if (folder) {
      let text = null;
      try {
        text = require('node:fs').readFileSync(require('./lib/permissionSync.js').recordFile(folder), 'utf8');
      } catch (e) {
        if (e?.code !== 'ENOENT') return true; // unreadable record: fail closed
      }
      if (text != null) record = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); // a parse error: the catch below
    }
    return (aa ?? require('./lib/approvalAsk.js')).queueWorkOn(k, queue, record);
  } catch {
    return true;
  }
}
// gh1 item 3: the GitHub CLI as a word (`gh`, `gh.exe`, a path to it), so the main session's gh writes reach the
// gh-write ask (lib/pushGuard.js ghWriteFinding). A false hit only means the line is read.
const GH_SHAPED = /(^|[\s;&|("'`\\/{])gh(\.exe)?(?=$|[\s;&|)"'`}])/i;

/** Main tree for an agent worktree (<root>/.claude/worktrees/<name>), otherwise the path itself. */
function mainTree(top) {
  return String(top).split(/[\\/]\.claude[\\/]worktrees[\\/]/)[0];
}

/** Only commands that can match: git, a deploy command or the first word of the migration command. Saves git calls. */
function canHit(raw, k) {
  // Without quotes and backslashes, so `g"i"t` and `g\it` reach the reading in lib/pushGuard.js too.
  const command = raw.replace(/["'\\]/g, '');
  // Also without PowerShell backticks and cmd carets (rest5 fix round 2), so `` g`it `` and `g^it` are read too.
  const bare = raw.replace(/["'\\`^]/g, '');
  // Without case (AUD-B3-1): `GIT push -f` runs git.exe on Windows, and lib/pushGuard.js reads it.
  if (/\bgit\b/i.test(bare)) return true;
  // git glued to an option before it (`env -S"git push"` loses its quotes above): read when the push word is there too.
  if (/git\b/i.test(bare) && /\bpush\b/i.test(bare)) return true;
  // An encoded PowerShell command hides every word, the push words too (MC-3): lib/pushGuard.js asks for it. Any word
  // the reading takes for the encoded flag counts (-e, -ec, -en, --, / and -enc:<b64>; rest5 fix round 1). The program
  // is tested on the raw line (rest5 fix round 2): with the backslashes gone, `…\v1.0\powershell.exe` had no word start.
  const { ENCODED_FLAG, unreadMode } = require('./lib/shellCommands.js');
  if (/(^|[\\/\s"'])(pwsh|powershell)(\.exe)?\b/i.test(raw) && raw.split(/\s+/).some((w) => ENCODED_FLAG.test(w))) return true;
  // A program only known at run time (`$x$y push`, a backtick command, `& (gcm git) push`, or any with
  // guards.unreadCommand not off): lib/pushGuard.js decides.
  if (/[$@`(]/.test(command) && (/\bpush\b/.test(command) || unreadMode(k.guards?.unreadCommand) !== 'off')) return true;
  const deploys = Array.isArray(k.deployCommands) ? k.deployCommands : [];
  const lower = command.toLowerCase(); // `Vercel --prod`, `Supabase db push` (AUD-B3-1)
  if (deploys.some((d) => String(d || '').trim() && lower.includes(String(d).trim().split(/\s+/)[0].toLowerCase()))) return true;
  const word = String(k.migrations?.pushCommand || '')
    .split(/\s+/)
    .filter((x) => x && !x.startsWith('-') && !['npx', 'npm', 'pnpm', 'yarn', 'exec'].includes(x));
  return word.length > 0 && lower.includes(word[0].toLowerCase());
}

/**
 * Does the project know the package? package.json or node_modules/.bin, in the folder npx runs in: the target of a
 * leading literal cd, else the nearest project up from the session's cwd (lib/pushGuard.js npxDir, knownPackageIn;
 * tc1 items 6 and 7). Read lazily, the first time npm/npx is actually assessed.
 */
function knownPackage(command, cwd) {
  const PG = require('./lib/pushGuard.js');
  return PG.knownPackageIn(PG.npxDir(command, cwd));
}

/**
 * PLUGIN-PUSH-1: does each folder a line moves to (the words of its cd commands, in order, from cwd) belong to the project at
 * root, as the CLI finds it (lib/projectRoot.js resolveRoots)? A folder that is not there yet, or is not one literal word, is
 * not known: false.
 */
function staysInProject(moves, cwd, root, env) {
  const PR = require('./lib/projectRoot.js');
  let dir = cwd;
  try {
    return moves.every((words) => {
      const to = words.filter((w) => !w.startsWith('-'));
      if (to.length !== 1 || /[$~*?`%[\]{}]/.test(to[0])) return false;
      const target = process.platform === 'win32' ? to[0].replace(/^\/([a-z])(?=\/|$)/i, '$1:/') : to[0];
      dir = require('node:fs').realpathSync.native(path.resolve(dir, target));
      return PR.samePath(dir, root) || PR.samePath(PR.resolveRoots({ cwd: dir, env }).main, root);
    });
  } catch {
    return false; // error-ignored: fail closed, the owner is asked
  }
}

/**
 * The real context of decideShell: the project's config, git through this run's budget, the data folder, the plugin's
 * own scripts and the push questions above. decideShell's `ctx` overrides any of it (the tests pass a config of their
 * own, no git and no guard log).
 */
function shellContext() {
  return {
    k: null, // config() when not given
    // AUD-B3-7 (C2): a built-in type (reviewer, ask, triage ...) gets the built-in set without the queue.json read.
    guardedTypes: (agentType) => require('./lib/trackGuard.js').queueAgentTypes(agentType),
    git,
    // PUSHGUARD-LAZY-1: marks a step as cut off when the run's budget is already spent (spent above), as git does.
    budgetDue: (step) => {
      if (budgetLeft() <= 0) spent(step);
    },
    dataFolder: () => dataFolder(),
    scriptsDir: path.dirname(fileURLToPath(import.meta.url)),
    configFile: (root) => require('./lib/queueConfig.js').configFile(root),
    env: process.env,
    readEnvironment: (...a) => readEnvironment(...a),
    questions: { batchQuestion, pushVerdict, tagOnBase, secretQuestion, controlsQuestion, trackingDeny, ownerPushQuestion, remoteTag },
    knownPackage,
    // A guarded agent's secret read in mode log: one guard-log row, never an answer.
    logSecretRead: (p, k, rule) => {
      const GL = require('./lib/guardLog.js');
      GL.recordHook({ guard: 'secrets', rule, decision: 'log', input: p, ms: GL.elapsedMs() }, { cfg: k });
    },
  };
}

/**
 * GT-M1: the push guard's whole decision path, in the hook's order, with no output and no exit: what the stdin handler
 * below answers, and what the tests call (guardsUnparsedFlow.test.ts), so a change to the order or the rules here is
 * what the tests see. `p` is the payload in the core's names (HK.read). The order:
 *   the kept secret answers (removed on a push line) -> away-mode files -> the orchestrator's shell rule (main session) -> a broken config -> secret reads (guarded) ->
 *   a track's heavy run outside the machine queue -> the cheap no-hit exit -> gate evidence tamper (guarded) ->
 *   the main tree's control files (guarded) -> lib/pushGuard.js assess -> approvals and away mode (lib/approvalAsk.js).
 * Returns { decision, reason, rule, guard, pkg, note, guarded }: decision null is no answer (the hook's quiet exit, or a
 * plain exit when `plain`); note is the heavy-run line of context to send with whatever is answered.
 */
export function decideShell(p, ctx = {}) {
  const c = { ...shellContext(), ...ctx, questions: { ...shellContext().questions, ...(ctx.questions ?? {}) } };
  const command = p.tool.input.command;
  const k = c.k ?? config();
  // agent_type exists only when the hook fires in a subagent (tracks, reviewers and helpers get the network guard).
  const agentType = typeof p.agent.type === 'string' ? p.agent.type : null;
  // The guarded types are read once (config + queue.json), and only in a subagent that is not a track: a track type is
  // guarded before the set is looked at (lib/pushGuard.js isGuardedAgent), and assess reads the set only through
  // isGuardedAgent, so a track's every call skips the queue.json read (PUSHGUARD-LAZY-1) with the same answer.
  const guardedTypes = agentType && !isTrackAgent(agentType) ? c.guardedTypes(agentType) : new Set();
  // Every subagent is guarded unless agentGuard excepts its type (owner decision B3, lib/agentGuard.js). agent_id is
  // only sent inside a subagent: a main session started with --agent has an agent_type and no agent_id.
  // queueRules: agentGuard.queueRules (lib/agentGuard.js queueRulesOn), read by lib/pushGuard.js assess.
  const agentGuard = {
    ...require('./lib/agentGuard.js').policyOf(k),
    queueRules: require('./lib/agentGuard.js').queueRulesOn(k),
    subagent: typeof p.agent.id === 'string' && p.agent.id !== '',
  };
  const guarded = isGuardedAgent(agentType, guardedTypes, agentGuard);
  // A track's heavy test run outside the machine queue (lib/heavyCommand.js, processGuard.heavyQueue warn): one line of
  // context for the agent, sent with whatever else the hook answers, or alone when nothing else is said.
  let note = null;
  const out = (decision, reason, rule, guard = 'push', pkg = null) => ({ decision, reason, rule, guard, pkg, note, guarded });
  const quiet = (extra = {}) => ({ decision: null, note, guarded, ...extra });
  const tool = typeof p.tool?.name === 'string' ? p.tool.name : null;
  const cwd = typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd();
  // PUSH-AUTO-SECRET-1: a push line of the main session removes every kept secret answer before anything is assessed, since
  // the owner may have taken it back; answeredSecret writes it again when this run accepts the yes. So a kept answer
  // stands only while the newest guard run on a push accepted it, whatever way out that run takes.
  if (!agentGuard.subagent && k.push?.mode === 'per-merge' && require('./lib/shellCommands.js').isPushLine(command, tool === 'PowerShell') && !require('./lib/pushBatch.js').dropSecretYes({ folderOf: () => c.dataFolder() }))
    note = 'The answer kept for the background push could not be removed, so it may still push: tell the owner.';
  // Away mode's own record (AUTO-2 r3, lib/awayMode.js shellWritesFile): away.json and queued-asks.json bind the owner's
  // answers to the exact lines, so no session (main or agent) writes them from the shell; `ravenseat away` does.
  const awayFile = require('./lib/awayMode.js').shellWritesFile(command);
  if (awayFile) return out('deny', `push-guard: ${require('./lib/awayMode.js').guardedReason(awayFile)}`, 'away-file');
  // A host that loads this hook as a library calls every shell Bash (as lib/pushGuard.js bashTool), so its lines are read as before.
  const bash = tool === 'Bash' && globalThis.RAVENSEAT_HOOK_LIBRARY !== true;
  const ownerRecord = require('./lib/approvalAsk.js').ownerRecordShellFinding(command, { transcript: p.transcript, folderOf: () => c.dataFolder(), cwd, bash, tool: globalThis.RAVENSEAT_HOOK_LIBRARY === true ? null : tool });
  // CI-00fea25: a queue agent's line that writes a main tree control file keeps the control-file deny and reason, also
  // when the owner record check fires first (a ~N short name in the path, as the CI runner's temp folder has, reads as unreadable).
  if (ownerRecord && guarded && !ctx.pastOwnerRecord) {
    let control = null;
    try {
      control = require('./lib/controlFiles.js').controlShellReason(command, { cwd, mainTree: k.root, scriptsDir: c.scriptsDir, configFile: c.configFile(k.root), env: c.env });
    } catch {
      control = null; // error-ignored: the owner record deny below still holds for a queue agent
    }
    if (control) return out('deny', control.reason, control.rule);
  }
  if (ownerRecord && !ctx.pastOwnerRecord) {
    const agent = guarded || agentGuard.subagent;
    // HF2-PUSH (HF2-OWNER find): the main session's owner-record ask goes through away mode like every other ask, so
    // no dialog waits while the owner is away (the line is queued and denied, as for config-error below).
    const awayRec =
      !agent && ownerRecord.decision === 'ask'
        ? require('./lib/awayMode.js').hookAway({
            cfg: k,
            folder: (() => {
              try {
                return c.dataFolder();
              } catch {
                return null; // no folder: the ask stays
              }
            })(),
            finding: ownerRecord,
            command,
            tool: tool ?? 'Bash',
            cwd,
          })
        : null;
    const shown = agent ? { ...ownerRecord, decision: 'deny' } : require('./lib/approvalAsk.js').forMode(ownerRecord, p.permissionMode, { away: awayRec });
    return out(shown.decision, `push-guard: ${shown.reason}`, ownerRecord.rule);
  }
  // queue.config.json exists but does not parse (lib/configGuard.js, review H3): the project's base branch,
  // migration guard and deploy commands are unknown, so a push, migration or deploy shaped command gets ask (main
  // session) or deny (queue agent). The main session stops here: the other rules would run on defaults that are not
  // the project's. A queue agent goes on through the rules below, which do not depend on the config (it never
  // pushes, runs only the allowed queue commands, has no network).
  // SECRET-YES-1: except a line that can hold a merge --allow-secret, which may send a branch whatever the config says.
  const secretShaped = !guarded && [/allow-/i, /secret/i].every((re) => re.test(command.replace(/['"`\\^]/g, '')));
  if (k.configError) {
    const answer = require('./lib/configGuard.js').answerForHook(command, k.configError, guarded);
    // REV-L1: the main session's config-error ask goes through away mode like every other ask.
    const awayCfg =
      answer?.decision === 'ask' && !guarded && !agentGuard.subagent
        ? require('./lib/awayMode.js').hookAway({
            cfg: k,
            folder: (() => {
              try {
                return c.dataFolder();
              } catch {
                return null; // no folder: the ask stays
              }
            })(),
            finding: { ...answer, rule: 'config-error' },
            command,
            tool: tool ?? 'Bash',
            cwd,
          })
        : null;
    const shown = answer ? require('./lib/approvalAsk.js').forMode({ ...answer, rule: 'config-error' }, p.permissionMode, { away: awayCfg }) : null;
    if (shown) return out(shown.decision, `push-guard: ${shown.reason}`, 'config-error');
    if (!guarded && !secretShaped) return quiet({ plain: true });
  }
  // A guarded agent printing secrets (lib/secretReads.js, guards.secretReads): "log" (default) records one row and
  // lets the command go on through the rules below; "block" denies it with the hint to reference the variable.
  if (guarded) {
    const SR = require('./lib/secretReads.js');
    // BOARD-KEY-1: the stored board key is never read by an agent, in every guards.secretReads mode.
    let folder = null;
    try {
      folder = c.dataFolder();
    } catch {
      folder = null; // error-ignored: no data folder, so there is no stored board key
    }
    if (SR.shellReadsBoardKey(command, { folder, cwd, shell: tool === 'PowerShell' ? 'powershell' : 'bash' }))
      return out('deny', `push-guard: ${SR.boardKeyReason()}`, 'key-file-read', 'secrets');
    const mode = SR.modeOf(k);
    const rule = mode === 'off' ? null : SR.readRule(command);
    if (rule && mode === 'block') return out('deny', `push-guard: ${SR.blockReason(rule)}`, rule, 'secrets');
    if (rule) {
      try {
        c.logSecretRead(p, k, rule);
      } catch {
        // error-ignored: the row is measurement only; the command is allowed either way
      }
    }
  }
  // A track's heavy test run outside the machine queue (lib/heavyCommand.js, roadmap 0s V10): warn (default) adds a
  // line of context and the command runs; deny refuses it with the wrapped command to run instead. Only while the gate
  // queue is on (the wrapper would not queue otherwise). Never waits: the hook has 30 s (hooks.json).
  if (guarded && isTrackAgent(agentType)) {
    try {
      const HC = require('./lib/heavyCommand.js');
      const mode = HC.modeOf(k);
      const match = mode === 'off' || !require('./lib/gateQueue.js').setupFrom(k).enabled ? null : HC.heavyMatch(command);
      const a = match ? HC.answer({ command, match, mode, cli: require('./lib/projectRoot.js').cliCommand({ fromWorktree: true }) }) : null;
      if (a?.decision === 'deny') return out('deny', `push-guard: ${a.text}`, 'heavy-unqueued', 'heavy');
      if (a) note = a.text;
    } catch {
      // error-ignored: a hint only; the other guards below still judge the command
    }
  }
  const gitContext = canHit(command, k);
  // The main session's overrides ask (lib/approvalAsk.js, approvals.ask): only a line that can hold one is read on.
  const mainSession = !agentGuard.subagent;
  // V1 (P0-3, owner decision Q-U2): a subagent the agent guard leaves out gets the main session's rules, never weaker
  // ones: its overrides, gh writes and asks go the main session's way (approvals, away mode).
  const approvalsOn = !guarded && require('./lib/approvalAsk.js').setupOf(k).ask;
  // PERM-12 (owner answer on PERM-9): with approvals.ask off, the override flags still ask while the Permission prompts
  // group queueWork is in force, since its allow rules would pass them without Claude Code's prompt. queue.json (its
  // permissions win, lib/permissionSync.js switchesFor) is read only for a line that can hold an override.
  const queueWorkAsk = !guarded && !approvalsOn && OVERRIDE_SHAPED.test(command) && queueWorkInForce(k, c);
  // gh1 round 5 (owner decision): a main-session gh line is read on whatever approvals.ask says.
  const maybeOverride =
    !guarded &&
    ((approvalsOn && OVERRIDE_SHAPED.test(command)) || queueWorkAsk || secretShaped || GH_SHAPED.test(command) || /--post\b/i.test(command) || GRANT_SHAPED.test(command) || powerShaped(command));
  // A gh line of any subagent, also with quotes or escapes inside the word, which the shell takes out (rule live-issue).
  const ghOfAgent = (Boolean(agentType) || agentGuard.subagent) && (/\bgh\b/i.test(command) || /\bgh\b/i.test(command.replace(/[\\`^]\r?\n|['"`\\^]/g, '')));
  if (!gitContext && !guarded && !maybeOverride && !ghOfAgent) return quiet();
  // Gate evidence (lib/gateEvidence.js): a queue agent may not record or touch it (deny; the orchestrator is free).
  // agentGuard.queueRules false lifts it with the other queue agent rules.
  // BATCH-S5 fix round 2 (review M1): the gate budget history (lib/gateBudget.js BUDGET_LOG) the same way.
  const tamper =
    guarded && agentGuard.queueRules
      ? (require('./lib/gateEvidence.js').tamperReason(command) ?? require('./lib/gateBudget.js').budgetLogShellReason(command))
      : null;
  // FR-6 (wired by gh1 item 4): the way out for a file of the agent's own whose text names a state file.
  if (tamper) return out('deny', `push-guard: ${tamper}. ${require('./lib/controlFiles.js').SHELL_WAY_OUT}`, 'state-file');
  // The main tree's control files (lib/controlFiles.js, controlFiles.guard): a queue agent's shell line that writes
  // one, or writes the git config, is denied. The plugin's own scripts are the folder this hook lives in.
  // Always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js): controlFiles.guard false in the config is ignored.
  if (guarded) {
    const control = require('./lib/controlFiles.js').controlShellReason(command, {
      cwd,
      mainTree: k.root,
      scriptsDir: c.scriptsDir,
      configFile: c.configFile(k.root),
      env: c.env,
    });
    if (control) return out('deny', control.reason, control.rule);
  }

  // The git calls only when the command can be a push or a migration push.
  // Also for a queue agent's `ravenseat add`, which only a track's own branch may run (lib/pushGuard.js agentAddReason).
  // PUSHGUARD-LAZY-1: and only when a rule reads them. assess gets the branch and the environment file as getters (each
  // asked once, the same value as before), so `git status`, which no rule asks the branch of, spawns no git at all,
  // while a push, a migration push or a track's add reads them exactly as before.
  const once = (f) => {
    let done = false;
    let v;
    return () => (done ? v : ((done = true), (v = f())));
  };
  // And for a gh line of a subagent: the rule live-issue asks where the task of its branch came from, and refuses without one.
  const branchOf = once(() => (gitContext || ghOfAgent || (guarded && /\badd\b/.test(command)) ? c.git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']) : null));
  const environmentOf = once(() => {
    // AUD-B3-7 (C1): no environment file, no toplevel spawn (readEnvironment answers null for it anyway).
    if (!gitContext || !k.migrations?.environmentFile) return null;
    const top = c.git(cwd, ['rev-parse', '--show-toplevel']);
    return c.readEnvironment([top, top && mainTree(top), k.root], k.migrations?.environmentFile);
  });
  // HOLE-1 kept: where the branch was asked before, a budget that is already spent still marks the step, so such a run
  // gets the same time-budget answer as before. Only a git call that no rule reads is skipped, never the budget.
  if (gitContext || ghOfAgent || (guarded && /\badd\b/.test(command))) c.budgetDue('git rev-parse');
  const Q = c.questions;
  let chatLine = null;
  let chatCommit = null;
  let chatQuestion = null;
  // PUSH-WORD-HOLD-1: the main session's own reading of the owner's chat lines, on the push line itself; what is held: the
  // word ({ reading, waiting }, null: not held) and the secret checks; and what passed: the owner lines named, and the
  // printed lines for the secret checks the owner answered.
  const read = mainSession && command.includes('reading:') ? require('./lib/pushBatch.js').pushReadingOf(command) : null;
  let reading = read?.reading ?? null;
  // PUSH-DOCS-1: a red check in push mode owner: the way on while it holds, or the line when the owner's yes let it through;
  // and what else the push says when it goes on (no proof recorded, no gates).
  let redHeld = null;
  const facts = new Set();
  const redAnswered = ({ tip, reason }) => {
    const PB = require('./lib/pushBatch.js');
    const code = PB.redCode(tip, reason);
    const yes = PB.redYesCheck({ cfg: k, transcript: p.transcript ?? null, code, tip });
    if (!yes.ok) {
      redHeld = { code, base: k.baseBranch, tip };
      return false;
    }
    // The yes is the newest owner line, so it answers for the lines before it too, as a reading that names them.
    reading = [reading, yes.named].filter(Boolean).join(' / ');
    facts.add(`push-check says BLOCKED for ${tip.slice(0, 7)} (${reason}); it goes out on the owner's answer "${yes.said}".`);
    return true;
  };
  let wordHeld = null;
  const named = [];
  const secretsHeld = [];
  const secretsPassed = new Set();
  let answerKept = null;
  const secretChat = (autoPush = false) =>
    mainSession
      ? {
          transcript: p.transcript,
          reading,
          autoPush,
          kept: (line) => (answerKept = line),
          folderOf: () => c.dataFolder(),
          held: (s) => {
            if (!secretsHeld.some((x) => x.code === s.code)) secretsHeld.push(s);
          },
          passed: (line, lines) => {
            secretsPassed.add(line);
            named.push(lines);
          },
        }
      : null;
  // The rules judge the push without its reading comment (pushReadingOf: nothing in it can run), or its words count as refs.
  const pushLine = read?.push ?? command;
  // TAG-YES-1: a tag or batch/ push on the owner's yes or order in the chat, and a tag push on their bare "push"
  // (TAG-GUARD-EASE-1; lib/pushBatch.js pushYesCheck); its line and its use go the way of the chat word's below.
  // tagAskable: a yes can let this tag push through (the held line says how).
  let tagAskable = false;
  let branchAskable = false;
  const chatYes = (kind, name, tip, question = null) => {
    const yes = require('./lib/pushBatch.js').pushYesCheck({ cfg: k, transcript: p.transcript ?? null, folderOf: () => c.dataFolder(), command: pushLine, powershell: tool === 'PowerShell', kind, name, tip, git: (args) => c.git(cwd, args) });
    if (yes.ok) [chatLine, chatCommit, chatQuestion] = [yes.line, yes.commit, question];
    else if (kind === 'tag') tagAskable = yes.ask;
    return yes;
  };
  // RELEASE-YES-1: the one GitHub release the owner said yes to (lib/pushBatch.js releaseYesCheck); its line and its use go
  // the same way. releaseAskable: a yes is all it misses (the held line says how to ask).
  let releaseAskable = false;
  let chatRule = 'push-questions';
  const releaseYes = (release, folder) => {
    const yes = require('./lib/pushBatch.js').releaseYesCheck({ cfg: k, transcript: p.transcript ?? null, folderOf: () => c.dataFolder(), cwd: folder ?? cwd, env: c.env, release, git: c.git, remoteTag: (name) => Q.remoteTag(k, name) });
    if (yes.ok) [chatLine, chatCommit, chatQuestion, chatRule] = [yes.line, yes.commit, 'Approval: this release writes to GitHub, and the use of the owner\'s answer could not be recorded.', 'gh-write'];
    else releaseAskable = yes.ask;
    return yes;
  };
  /** The question about the owner's word for a push of the base (null: none); a word that counts gives its line and its use. */
  let wordCounted = false;
  const askWord = (sent, cfg, held) =>
    Q.ownerPushQuestion(cwd, cfg, { sent, transcript: p.transcript, reading, command: pushLine, held, named: (lines) => named.push(lines), folderOf: () => c.dataFolder(), said: (line, commit, question) => ((wordCounted = true), (chatLine = line), (chatCommit = commit), (chatQuestion = question)) });
  /**
   * The question `asked`, or null when the owner's word counts for this push. Only push.mode owner has read the word by now, so
   * another mode reads it here; a word that does not count is held as in owner mode (wordHeld: the way on), with the reason.
   */
  const unlessWord = (asked, sent) => {
    if (wordCounted) return null;
    if (require('./lib/pushBatch.js').ownerAskOn(k)) return asked; // the owner question beside it has the reason
    askWord(sent, { ...k, push: { ...k.push, mode: 'owner' } }, (h) => (wordHeld = h));
    if (wordCounted) return null;
    return wordHeld?.why ? `${asked} ${wordHeld.why}` : asked;
  };
  let verdictWhy = null; // why push-check holds this push, also when another question on the line gives the answer its rule
  let answer = assess(pushLine, {
    get branch() {
      const branch = branchOf();
      return branch === 'HEAD' ? null : branch;
    },
    get environment() {
      return environmentOf();
    },
    baseBranch: k.baseBranch,
    branchPrefix: k.branchPrefix,
    allowBranches: k.push?.allowBranches,
    allowedBranchQuestion: (name, src) => Q.secretQuestion(cwd, k, name, src, secretChat()),
    // HF2-PUSH A1: with the CI proof on (push.ciProof and push.ciProofWorkflows, as lib/pushBatch.js ciProofOn), the
    // proof push to a batch/ branch (lib/pushBatch.js proofStep) is the queue's own step: the main session's plain push
    // of it gets no push-branch question. The tracking deny and the secret question still run on what it sends; a
    // forced push or a delete of it is judged as before.
    proofBranches: mainSession && proofOn(k) ? ['batch/*'] : [],
    // PUSH-WORD-ONLY-1: such a push needs the owner's "push" like the base (lib/pushBatch.js proofWordCheck); its use is
    // recorded as the chat word's (chatLine, chatCommit below), so the CI-fix re-push cover holds for both.
    proofWord: mainSession && proofOn(k)
      ? (src, name) => {
          let folder = null;
          try {
            folder = c.dataFolder();
          } catch {
            folder = null; // error-ignored: no folder, so proofWordCheck denies (fail closed)
          }
          const timeLog = require('./lib/queueConfig.js').timeLog(process.env, k);
          const w = require('./lib/pushBatch.js').proofWordCheck({ cfg: k, transcript: p.transcript ?? null, folder, timeLog, cli: require('./lib/projectRoot.js').cliCommand(), reading });
          if (w.read) named.push(w.read);
          if (!w.deny && w.line && !chatLine) {
            chatLine = w.line;
            chatCommit = w.commit;
          }
          if (!w.deny) return null;
          const tip = /^\w/.test(String(src ?? '')) ? c.git(cwd, ['rev-parse', '-q', '--verify', `${src}^{commit}`]) : null;
          const yes = tip ? chatYes('batch', name, tip, `a push to ${name} needs your word, and the use of your yes could not be recorded`) : null;
          if (yes?.ok) return null;
          return yes?.why ? `${w.deny} (The owner's answer did not count: ${yes.why}.)` : w.deny;
        }
      : undefined,
    migrations: k.migrations,
    deployCommands: k.deployCommands,
    unreadCommand: require('./lib/shellCommands.js').unreadMode(k.guards?.unreadCommand),
    agentType,
    guardedTypes,
    agentGuard,
    // Lazy: npxDir costs four git spawns, and most guarded lines never ask about a package (audit 11.12).
    knownPackage: guarded
      ? (() => {
          let kp = null;
          return (name) => (kp ??= c.knownPackage(command, cwd))(name);
        })()
      : undefined,
    // guards.agentPackages (tc1): the owner's extra npx names; lib/pushGuard.js checks each name.
    agentPackages: guarded ? k.guards?.agentPackages : undefined,
    // Push mode threshold, below minTasks: the owner's "push" is the answer, as push-check says (lib/pushBatch.js nextStep).
    batchQuestion: (sent) => {
      const asked = Q.batchQuestion(cwd, k, sent);
      const counts = asked && mainSession && !require('./lib/pushBatch.js').ownerAskOn(k) && unlessWord(asked, sent) === null;
      return counts ? null : asked;
    },
    pushVerdict: (info) => (verdictWhy = Q.pushVerdict(cwd, k, mainSession ? { ...info, red: redAnswered, tell: (line) => facts.add(line) } : info, mainSession)),
    // PUSH-DOCS-1: in push mode owner the owner's "push" that names this branch, or their yes to the question that names it, is
    // the answer to the question about a branch that is not the base. On the configured remote, named on the line.
    branchWord: mainSession && require('./lib/pushBatch.js').ownerAskOn(k)
      ? ({ name, src, remote }) => {
          const PB = require('./lib/pushBatch.js');
          // Only a push alone on its line: a command before it can move the branch after its tip is read here.
          const alone = PB.pushAlone(pushLine);
          if (remote !== (k.remote || 'origin') || alone?.remote !== remote || alone.dst.replace(/^refs\/heads\//, '') !== name) return false;
          const tip = c.git(cwd, ['rev-parse', '-q', '--verify', `${src === name ? `refs/heads/${name}` : src}^{commit}`]);
          if (!tip) return false;
          const w = PB.branchWordCheck({ cfg: k, transcript: p.transcript ?? null, folder: c.dataFolder(), name, src, tip, git: (args) => c.git(cwd, args), cli: require('./lib/projectRoot.js').cliCommand(), reading });
          const asked = `a push of ${name} needs your word, and the use of your answer could not be recorded`;
          if (w.skip) {
            if (w.read) named.push(w.read);
            [chatLine, chatCommit, chatQuestion] = [w.line, w.commit, asked];
            return true;
          }
          const yes = chatYes('branch', name, tip, asked);
          branchAskable = yes.ask === true;
          // The word names this branch, and only newer lines of the owner hold it: the held line says how to name them.
          if (!yes.ok && (w.reading || w.waiting)) wordHeld = { reading: w.reading, waiting: w.waiting, ask: branchAskable };
          return yes.ok;
        }
      : undefined,
    // FR-19 (push.tagAsk, on by default since Q-U2, off when exactly false): a tag whose commit the remote base already
    // has, and a plain `git push --tags`, ask instead of the deny.
    tagOnBase: mainSession ? (name) => Q.tagOnBase(cwd, k, name) : undefined,
    tagAsk: k.push?.tagAsk !== false,
    tagWord: mainSession ? (tag, sha) => chatYes('tag', tag, sha, `a push of tag ${tag} needs your word, and the use of your answer could not be recorded`) : undefined,
    releaseYes: mainSession ? releaseYes : undefined,
    mainCd: mainSession ? (line) => require('./lib/pushBatch.js').mainCdOf(line, (args) => c.git(cwd, args), tool === 'PowerShell') : undefined,
    // Q-U2 (push.otherBranches, "ask" by default): the main session's plain push of another branch asks; "deny" denies.
    otherBranches: k.push?.otherBranches === 'deny' ? 'deny' : 'ask',
    secretQuestion: (src, remote) => Q.secretQuestion(cwd, k, k.baseBranch, src, secretChat(remote === (k.remote || 'origin'))),
    // PUSH-WORD-NO-GATES-1: a host where no person can answer a question here (ctx.noGates: policyAntigravity.js ownerPush, for
    // Codex too) says it as a line when the owner's word covers this push. Claude Code never passes noGates: it asks, but in
    // push mode owner a word that counts is enough there too (PUSH-DOCS-1).
    controlsQuestion: (sent) => {
      const asked = Q.controlsQuestion(cwd, k, sent);
      const host = typeof c.noGates === 'function';
      if (!asked || !(host || wordCounted)) return asked;
      const held = unlessWord(asked, sent);
      if (!held && host) c.noGates();
      else if (!held) facts.add('No gates are set up, so nothing automatic checked this push.');
      return held;
    },
    trackingDeny: (name, src, remote) => Q.trackingDeny(cwd, k, name, src, remote),
    mainSession,
    // pg2 R2: the PowerShell tool's expression statements are no call (main session only, lib/pushGuard.js).
    tool,
    // The track branch's tip in the reason: one git call, only when an override of a merge is found.
    approvals:
      !guarded
        ? {
            ask: approvalsOn,
            queueWork: queueWorkAsk,
            deliver: k.configError ? null : (k.merge?.deliver ?? null),
            ownerLineMode: k.approvals?.ownerLine,
            protectedGrantDialog: k.approvals?.protectedGrantDialog,
            ownerAssent: k.approvals?.assent ?? 'loose',
            ...require('./lib/approvalAsk.js').ownerAnswerOptions(p.transcript, () => c.dataFolder()),
            // PERM-12D: an edit --by owner that grants one of the project's protected files keeps its dialog.
            protectedPaths: Array.isArray(k.protectedPaths) ? k.protectedPaths : [],
            pluginMay: (name) => require('./lib/pluginFetch.js').powersNow(k, name, k.root),
            sameProject: (moves) => staysInProject(moves, cwd, k.root, c.env),
            boardPort: Number(k.board?.port ?? 2000),
            tipOf: (id) => c.git(cwd, ['rev-parse', '-q', '--verify', '--short=7', `refs/heads/${k.branchPrefix}${id}`]),
            // A GitHub write's --post (cli/ghWrite.mjs): the saved preview's targets and visibility for the question.
            outboundPreview: () => {
              try {
                return require('./lib/ghOutbound.js').readPreview(c.dataFolder());
              } catch {
                return null;
              }
            },
          }
        : null,
    // PUSH-CHAT-1: the owner's chat word may stand in for the owner-mode question; its line goes out with the answer.
    ownerPushQuestion: mainSession
      ? (sent) => {
          const asked = askWord(sent, k, (h) => (wordHeld = h));
          if (asked) wordHeld ??= { reading: null, waiting: false }; // push.chatWord off: only a new answer settles it
          return asked;
        }
      : undefined,
    // Off switches (owner request 02.12): lib/pushGuard.js reads each value and falls back to the default when malformed.
    irreversible: k.push?.irreversible,
    unreadPush: k.push?.unreadAsk,
    // share.trackingGuard is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js): not passed, so a tracking reason denies.
    agentNetwork: k.guards?.agentNetwork,
    warn: (text) => {
      note = note ? `${note} ${text}` : text;
    },
  });
  // PUSH-CHAT-1: the chat word line, and its use recorded, only when the push goes on without a dialog (no other
  // question, no deny): an asked or refused push leaves the word as it was (fix round 1 M2). A use that cannot be
  // recorded in full after its retry but whose marker was written (lib/pushBatch.js CHAT_WORD_UNRECORDED) still goes on
  // and prints that line too (HOOK-CHATWORD-1); any other answer (false: no marker, so the word could never be spent)
  // asks the owner question after all (fix round 2 L1, KS-S41, fail closed).
  // PUSH-FRICTION-1 (P0-2): a call a folded check refuses (owner-first, prompt shape; ctx.denies) never runs, so the
  // word is not used for it.
  const refused = Array.isArray(ctx.denies) && ctx.denies.length > 0;
  // A dry run pushes nothing: the word lets it through but is not used, or a later "wait" would no longer hold the real push.
  // useWord: for pushWordUsed below, when the owner's override opens this held push, which then uses up both words, also a
  // "push" that only the newer lines (the override itself) kept from counting.
  const useWord = dryPushLine(pushLine, tool === 'PowerShell') ? null : chatLine ? () => (typeof chatCommit === 'function' ? chatCommit() : false) : (wordHeld?.spend ?? null);
  if (chatLine && !refused && (!answer || answer.decision === 'allow') && !dryPushLine(pushLine, tool === 'PowerShell')) {
    const used = typeof chatCommit === 'function' ? chatCommit() : undefined;
    if (used === true || used === require('./lib/pushBatch.js').CHAT_WORD_UNRECORDED) {
      const line = used === true ? chatLine : `${chatLine} ${used}`;
      note = note ? `${note} ${line}` : line;
    } else {
      answer = { decision: 'ask', rule: chatRule, reason: chatQuestion ?? 'push.mode is owner: push?', approval: true };
      chatLine = null; // the word did not count after all, so the held line does not say it did
    }
  }
  if (!refused && (!answer || answer.decision === 'allow')) note = [note, ...facts, ...secretsPassed].filter(Boolean).join(' ') || note;
  if (answerKept) note = [note, answerKept].filter(Boolean).join(' '); // also when something else holds the push: the answer is kept either way
  if (!answer) return quiet({ useWord });
  // PUSH-WORD-HOLD-1: what the held line says instead of "wait for the word" (lib/noDialog.js held). An owner message
  // still in the input queue is for this session to read, never a question or a dialog for the owner, whatever
  // approvals.dialog says: one plain line, and the same push again. What else would ask comes up then.
  const waiting = wordHeld?.waiting === true || secretsHeld.some((s) => s.waiting);
  const held = wordHeld !== null || secretsHeld.length > 0;
  const push = {
    blocked: Boolean(verdictWhy),
    accepted: chatLine != null,
    // Outside push mode owner no word of the owner opens a push that push-check blocks, so the line does not wait for one.
    verdict: answer.rule === 'push-verdict' && redHeld === null && !require('./lib/pushBatch.js').ownerAskOn(k),
    // TAG-YES-1: only when the missing word is all that holds it (`git push --tags` on main misses more).
    ask: (answer.rule === 'push-tag' && tagAskable) || (answer.rule === 'push-branch' && branchAskable) || ((answer.rule === 'push-questions' || (answer.rule === 'push-verdict' && redHeld !== null)) && wordHeld?.ask === true),
    release: answer.rule === 'gh-write' && releaseAskable,
    waitsForWord: wordHeld !== null && !wordHeld.reading,
    way: held ? require('./lib/pushBatch.js').pushReadingWay({ word: wordHeld?.reading ?? null, named: named.filter(Boolean).join(' / '), said: reading, waiting, secrets: secretsHeld }) : null,
  };
  // PUSH-DOCS-1: the red check's own way on, before the reading (which is copied from the end of the line). When the owner's
  // word is missing too, one question covers both, if it may be asked. Not while a message of theirs waits: that comes first.
  if (redHeld && !waiting && (!push.waitsForWord || push.ask)) push.way = [require('./lib/pushBatch.js').redWay(redHeld, push.waitsForWord), push.way].filter(Boolean).join(' ');
  if (waiting && answer.decision === 'ask') return { ...out('deny', `push-guard: ${push.way}`, 'push-questions', 'push'), push };
  // An approval ask (lib/approvalAsk.js) is a deny in dontAsk and bypassPermissions, where no one sees the dialog.
  // Away mode (AUTO-2, lib/awayMode.js): while the owner is away a main-session ask of any kind is a deny, and the
  // exact line is queued as owner question ask-<n>, so no dialog ever waits on an empty chair.
  const away =
    answer.decision === 'ask' && !guarded
      ? require('./lib/awayMode.js').hookAway({
          cfg: k,
          folder: c.dataFolder(),
          finding: answer,
          command,
          tool: tool ?? 'Bash',
          cwd,
          description: typeof p.tool.input?.description === 'string' ? p.tool.input.description : undefined,
          // REV-H1: each named track branch's tip, so apply refuses the line when one moved since.
          tipOf: (id) => c.git(cwd, ['rev-parse', '-q', '--verify', `refs/heads/${k.branchPrefix}${id}`]),
        })
      : null;
  const final = require('./lib/approvalAsk.js').forMode(answer, p.permissionMode, { away });
  // forMode already made it a deny (a mode with no dialog, or away): held() leaves a deny alone, so the way on goes here.
  const reason = push.way && answer.decision === 'ask' && final.decision === 'deny' ? `${final.reason} ${push.way}` : final.reason;
  return { ...out(final.decision, `push-guard: ${reason}`, final.rule ?? 'other', 'push', final.package ?? null), push, useWord };
}

/**
 * The main session's held write to the owner records, which decideShell answers before its other rules: what those rules
 * say about the same line, so the owner's override never hides a hard denial or another question (lib/ownerOverride.js).
 * Any other answer, or one the override cannot open, comes back unchanged. The rules run as for a refused call (`denies`),
 * so the owner's push word is not used here.
 */
export function withRest(p, r, ctx, decide = decideShell) {
  if (r.decision !== 'ask' || r.rule !== 'owner-record-write' || !require('./lib/ownerOverride.js').canUse(p, { cfg: ctx.k, rule: r.rule, env: ctx.env ?? process.env })) return r;
  const rest = decide(p, { ...ctx, denies: [{ reason: r.reason }], pastOwnerRecord: true });
  if (rest.decision === 'deny') return rest;
  return { ...r, useWord: rest.useWord ?? null, note: rest.note ?? r.note, reason: rest.decision === 'ask' ? `${r.reason} Also: ${rest.reason}` : r.reason };
}

/** One `git push` of plain words and nothing else on the line, so it sends commits of the repo in the call's own folder. */
const PLAIN_PUSH = /^[ \t]*git[ \t]+push(?:[ \t]+(?:-u|--set-upstream|--no-verify|-q|-v|[\w.][\w./:@~^+-]*))*[ \t]*(?:#[^\n]*)?$/;

/**
 * What an override for this line is bound to: '' when it pushes nothing, else the commit checked out and the tip of every
 * branch and tag the line names. null when that cannot be told (another folder, more on the line, a git failure).
 */
function pushedNow(cwd, command, rule) {
  if (!/push/.test(rule) && !/\bgit\b[\s\S]*\bpush\b|--push\b/i.test(command)) return '';
  if (!PLAIN_PUSH.test(command)) return null;
  const head = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD']);
  const refs = git(cwd, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads', 'refs/tags']);
  if (!head || refs === null) return null;
  return [head, ...refs.split('\n').filter((l) => command.includes(l.split(' ')[0]))].join(' ');
}

/** Is the owner's push word used up with a push the override opened? True also when the line used none. */
function pushWordUsed(r) {
  if (typeof r.useWord !== 'function') return true;
  const used = r.useWord();
  return used === true || used === require('./lib/pushBatch.js').CHAT_WORD_UNRECORDED;
}

/**
 * The answer when the time budget ran out with no finding (PERM-12D): a guarded agent is denied; the main session is
 * asked only for a critical-shaped line (lib/approvalAsk.js timeBudgetAnswer), any other line is denied. AUD-B3-4 (B5):
 * that ask goes through away mode like every other main-session ask: queueAway (lib/awayMode.js hookAway, null at
 * home) queues the line, and the answer is the away deny naming ask-<n> instead of a dialog no one sees.
 * @param {string} command
 * @param {{ guarded?: boolean, text: string, permissionMode?: string, queueAway?: (finding: object) => object|null }} o
 * @returns {{ decision: string, reason: string }}
 */
export function timeBudgetDecision(command, { guarded = false, text, permissionMode, queueAway } = {}) {
  const AA = require('./lib/approvalAsk.js');
  const t = guarded ? { decision: 'deny', reason: text } : AA.timeBudgetAnswer(command, text);
  if (t.decision !== 'ask' || typeof queueAway !== 'function') return t;
  const finding = { decision: 'ask', rule: 'time-budget', reason: t.reason };
  let away = null;
  try {
    away = queueAway(finding);
  } catch {
    away = null; // error-ignored: hookAway never throws; at home the ask stays
  }
  return away ? AA.forMode(finding, permissionMode, { away }) : t;
}

let input = '';
if (!AS_LIBRARY) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (input += d));
  process.stdin.on('end', () => {
    if (loadError) return void failSafe(input, loadError);
    try {
      const p = HK.read(read(input));
      const command = p?.tool.input?.command;
      // HOOK-TIMEOUT: a run that decides nothing (no row of its own, `logged`) but was slow writes one guard-slow row with
      // its run time (lib/guardLog.js recordSlow), on whichever exit it takes. Synchronous, as an exit listener must be.
      // HOOK-MERGE-1 review L1: registered before the folded checks, so a slow fold shows too; the config is read here
      // only when the run had not read it yet (a call without a command never reads it otherwise).
      let logged = false;
      let k = null;
      process.on('exit', () => {
        if (logged || !p) return;
        try {
          const GL = require('./lib/guardLog.js');
          GL.recordSlow({ guard: 'push', ms: GL.elapsedMs(), input: p }, { cfg: k ?? config() });
        } catch {
          // error-ignored: the row is measurement only
        }
      });
      // HOOK-MERGE-1: the folded checks first (they read no git and no config), so a call without a command (Monitor)
      // still gets OWNER-ACK, as the old hook on matcher "*" gave it.
      const denies = foldedDenies(p);
      if (!p || typeof command !== 'string') {
        if (!denies.length) process.exit(0);
        return void writeThenExit(JSON.stringify(HK.deny('PreToolUse', denies.map((d) => d.reason).join('\n'))));
      }
      k = config();
      // The decision (GT-M1: decideShell above, the same function the tests call); the answer and its row below.
      const r = withRest(p, withFolded(decideShell(p, { k, denies }), denies), { k });
      // The heavy-run line of context (lib/heavyCommand.js), sent with whatever is answered.
      const heavyNote = [r.note, fold?.ownerFirstNote?.(p)].filter(Boolean).join('\n') || null;
      // HOLE-1: what the answer says when the time budget ran out (budgetOut): the checks after that step were cut off,
      // so "nothing found" is not known.
      const budgetText = () =>
        `The push guard ran out of its ${budgetMs >= 1000 ? `${Math.round(budgetMs / 100) / 10} s` : `${budgetMs} ms`} time budget ` +
        `in ${budgetOut}, so it could not ` +
        'finish its checks of this command (Claude Code stops the hook at 30 s, and a stopped guard refuses the call with ' +
        'no reason). Nothing has run. Try again; if it keeps happening, git, gh or the secret scan is slow in this checkout.';
      // The answer, and its row in the time log (lib/guardLog.js, guardLog.enabled): the guard and the rule, never the
      // command. The append is synchronous, so it is done before the exit.
      // pkg: the npm name of an npx-unknown decision (tc1 item 5), for the guard log row; never command text.
      const answerWith = (decision, reason, rule, guard = 'push', pkg = null) => {
        // The owner's override word (lib/ownerOverride.js): an opened call gets no permission decision, only a line of
        // context, so Claude Code's own permission rules still stand. Not when a check was cut off (budgetOut).
        let word = null;
        if (decision === 'ask' && !budgetOut && !r.guarded) {
          const OO = require('./lib/ownerOverride.js');
          // A push is held for the commits it names now; git() sets budgetOut when it is cut off, so that is looked at again.
          // A push that push-check blocks is judged as that, whatever rule names the answer (a tag on the same line).
          const o = OO.judge(p, { cfg: k, rule: r.push?.blocked ? 'push-verdict' : rule, folder: dataFolder, state: () => pushedNow(p.cwd, command, rule) });
          if (o.opened && !budgetOut && pushWordUsed(r)) {
            require('./lib/approvalAsk.js').settleOwnerSpends('allow');
            logged = true;
            const GL = require('./lib/guardLog.js');
            GL.recordHook({ guard, rule: OO.logRule(rule), decision: 'log', input: p, pkg, ms: GL.elapsedMs() }, { cfg: k });
            return void writeThenExit(JSON.stringify(HK.context('PreToolUse', [OO.openedNote(rule, o.word), heavyNote].filter(Boolean).join('\n'))));
          }
          word = o.opened ? null : o.word;
        }
        // FL-9 (lib/guardLog.js askHint, guards.askRepeatHint): the Nth ask of the same pattern in this session gets one
        // more line with the smallest fix. It only adds text; the answer stays an ask.
        if (decision === 'ask') {
          const shape = require('./lib/guardLog.js').askShape(command);
          const hint = require('./lib/guardLog.js').askHint({
            guard,
            rule,
            shape,
            session: p.session,
            cfg: k,
          });
          if (hint) reason = `${reason}\n${hint}`;
        }
        // HOLE-1: a finding made while some check was cut off says so too.
        if (budgetOut && rule !== 'time-budget') reason = `${reason}\n${budgetText()}`;
        // NO-DIALOG-1 (lib/noDialog.js): with approvals.dialog off (the default) an ask becomes a one-line deny that
        // names the owner question for the chat; on keeps Claude Code's dialog.
        ({ decision, reason } = require('./lib/noDialog.js').held(decision, reason, { cfg: k, rule, push: r.push, word }));
        require('./lib/approvalAsk.js').settleOwnerSpends(decision); // OWNER-LINE-LLM-1 r3 (P0-5): a refused call gives back the owner line it spent
        const out = HK.decision('PreToolUse', decision, reason);
        if (heavyNote) out.hookSpecificOutput.additionalContext = heavyNote;
        logged = true;
        try {
          // ms (HOOK-TIMEOUT): the hook's run time up to this answer, so a slow guard shows next to its decision.
          const GL = require('./lib/guardLog.js');
          GL.recordHook({ guard, rule, decision, input: p, pkg, ms: GL.elapsedMs() }, { cfg: k });
        } catch {
          // error-ignored: the decision is written; the row is measurement only
        }
        writeThenExit(JSON.stringify(out));
      };
      // PERM-12D fix round 3 (L1): an allow found after the budget ran out is not kept; the time-budget answer below.
      if (require('./lib/approvalAsk.js').keepsDecisionAfterBudget(r.decision, budgetOut))
        return void answerWith(r.decision, r.reason, r.rule, r.guard, r.pkg);
      // A broken config and the main session: the plain exit, no other rule ran.
      if (r.plain) process.exit(0);
      // Cut off with no finding: never a silent pass. A queue agent is denied. PERM-12D (owner 15.12): the main session is
      // asked only for a line that looks like a push, a deploy, a gh call or an override; any other line is denied with
      // one line to run it again (lib/approvalAsk.js timeBudgetAnswer), so a slow checkout gives no dialog.
      if (budgetOut) {
        // AUD-B3-4 (B5): while the owner is away the critical-shaped ask is queued and denied, as every other ask.
        const queueAway = (finding) =>
          require('./lib/awayMode.js').hookAway({
            cfg: k,
            folder: dataFolder(),
            finding,
            command,
            tool: typeof p.tool?.name === 'string' ? p.tool.name : 'Bash',
            cwd: typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd(),
            description: typeof p.tool.input?.description === 'string' ? p.tool.input.description : undefined,
          });
        const t = timeBudgetDecision(command, { guarded: r.guarded, text: budgetText(), permissionMode: p.permissionMode, queueAway });
        return void answerWith(t.decision, `push-guard: ${t.reason}`, 'time-budget');
      }
      if (heavyNote) return void writeThenExit(JSON.stringify(HK.context('PreToolUse', heavyNote)));
      process.exit(0);
    } catch (e) {
      failSafe(input, e);
    }
  });
}
