// =============================================================
// pushGuardDeadline.test.ts: the push guard hook keeps one time budget below its 30 s hook timeout (HOLE-1,
// HOOK-TIMEOUT).
//
// Why: hooks/hooks.json gives hook-push-guard.mjs a timeout and `"onFailure": "block"`. gh (the CI proof, up to 4 s),
// the secret scan (up to 6 s) and git calls with no timeout ran one after another, so a slow checkout could pass the
// timeout; Claude Code then kills the hook and refuses the call with no reason the user can act on. The hook now gives
// every call only what is left of one budget (25 s under the 30 s timeout, HOOK-TIMEOUT; 8 s under 10 s before, which a
// machine loaded by gates kept passing; QUEUE_PUSH_GUARD_BUDGET_MS makes it shorter for the tests) and, when it runs
// out, answers with the reason: ask for the main session, deny for a queue agent.
//
// Locks: with a gh stand-in that never answers and a short budget, the hook answers within the budget (not after gh's
// own 4 s) and names the budget and the step; a run with time to spare says nothing about the budget; a budget
// override can only shorten it. HOOK-TIMEOUT: the decision row carries the hook's run time (`ms`), and a run that
// decides nothing but passes the slow threshold (QUEUE_GUARD_SLOW_MS in the test) writes one guard-slow row.
//
// E2E-DEFERRED-1 (KS-S23 rests, through the real hook): (a) tipState adds lib/prepushEvidence.js blockedTexts to
// push-check's verdict, so with push.ciProof on and push.prepush set a base push with no pre-push record, or a record of
// another tip, is a push-verdict ask in the main session and a deny for an agent that may push the base, and a green
// record of exactly the tip adds nothing; (b) the keepsDecisionAfterBudget wiring: an owner-line allow found after a
// budgeted step (git) ran out is not kept, the answer is the time-budget one with its text. Each fails without its wiring.
//
// The git parts run against a TEMPORARY repo with a bare remote in os.tmpdir() (never the main repo, never git config).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* Windows can hold a file for a moment; os.tmpdir is cleaned up anyway */
    }
  }
});

/**
 * A queue project with push.ciProof on, one merged task on main that is not pushed, a full gate that is required and
 * not recorded (so the guard asks gh for a CI proof), and a gh stand-in (QUEUE_CI_GH) that never answers.
 */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-push-deadline-'));
  temporary.push(root);
  const dir = path.join(root, 'work');
  const bare = path.join(root, 'remote.git');
  fs.mkdirSync(dir);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepoWithOrigin(dir, bare, { branch: 'main', files: { 'README.md': 'README.md 1\n' }, message: 'start' });
  g(['checkout', '-q', '-B', 'queue/A-1']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g(['add', '--', 'a.txt']);
  g(['commit', '-q', '-m', 'feat: A-1']);
  g(['checkout', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '--no-edit', 'queue/A-1']);
  g(['remote', 'set-url', 'origin', 'https://github.com/acme/app.git']);
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(dir, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'main',
      remote: 'origin',
      branchPrefix: 'queue/',
      push: { controlsWarning: false, ownerAsk: false, minTasks: 1, ciProof: true, ciProofWorkflows: ['CI'] },
      gates: { full: ['node -e "process.exit(0)"'] },
      agentGuard: { enabled: false },
    }),
  );
  const fake = path.join(root, 'fake-gh');
  fs.mkdirSync(fake);
  // As a script (the push guard runs it as a child process): never answers.
  fs.writeFileSync(path.join(fake, 'gh.mjs'), 'setInterval(() => {}, 1000);\n');
  const timeLog = path.join(data, 'times.jsonl');
  const env = (budget?: number, more: Record<string, string> = {}) =>
    cleanEnv({
      QUEUE_ROOT: dir,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: dir,
      QUEUE_TIME_LOG: timeLog,
      QUEUE_CI_GH: path.join(fake, 'gh.mjs'),
      QUEUE_SECRET_SCANNER: 'builtin',
      QUEUE_PUSH_GUARD_BUDGET_MS: budget === undefined ? undefined : String(budget),
      ...more,
    });
  const hook = (command: string, budget?: number, extra: object = {}, more: Record<string, string> = {}) => {
    const r = runNode(HOOK, [], { input: JSON.stringify({ tool_input: { command }, cwd: dir, ...extra }), env: env(budget, more), timeoutMs: 40_000 });
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    return { ms: r.ms, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null };
  };
  /** The guard rows in the time log so far. */
  const rows = (): any[] =>
    fs.existsSync(timeLog)
      ? fs
          .readFileSync(timeLog, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((r) => r.wave === 'guard')
      : [];
  return { hook, rows, agent: { agent_type: 'general-purpose', agent_id: 'a1' } };
}

describe('the push guard hook keeps one time budget (HOLE-1)', () => {
  it('a gh that never answers is cut off at the budget, and the answer names the budget and the step', () => {
    const p = project();
    // 1 s budget: before HOLE-1 the hook waited gh's own 4 s, whatever the budget. On a busy machine the budget may run
    // out in a git call before gh is asked; the answer names that step instead. TSTL-5B: 1 s, not 2 s, so the calm run
    // (the budget plus about 90 ms) stays under half the 4 s limit below; at 2 s it was 2.09 s, under 2x.
    const main = p.hook('git push origin main', 1000);
    const reason = String(main.out?.permissionDecisionReason);
    expect(reason).toMatch(/ran out of its 1 s time budget in (gh \(the CI proof\)|git [a-z-]+)/);
    expect(reason).toContain('Nothing has run. Try again');
    // Cut off at gh: a question. Cut off earlier, the check of the files the commits carry may be the one that could
    // not run, and that check fails closed (ARK-1 T2), so a deny is right there too.
    if (reason.includes('in gh (the CI proof)')) expect(main.out.permissionDecision, reason).toBe('ask');
    else expect(['ask', 'deny'], reason).toContain(main.out.permissionDecision);
    // The budget counts from node's start; the 4 s gh limit is never reached. Wall time on purpose: it catches a hook
    // that waits gh's own 4 s past the budget (the HOLE-1 regression). Calm about 1.1 s, so 4 s is over 2x that.
    expect(main.ms).toBeLessThan(4000);

    const agent = p.hook('git push origin main', 2000, p.agent);
    expect(agent.out?.permissionDecision).toBe('deny');
    // Q-U2: a subagent pushing the base is denied by subagent-base-push before any slow step; either deny is right.
    expect(agent.out.permissionDecisionReason).toMatch(/time budget|A subagent does not push baseBranch/);
    // Same regression for a subagent: its deny comes before any slow step, so it never waits on gh. Calm about 600 ms.
    expect(agent.ms).toBeLessThan(4000);

    // HOOK-TIMEOUT: each decision row carries the hook's own run time, whole ms, no more than the run took outside.
    const logged = p.rows();
    expect(logged.map((r) => r.event)).toEqual(['guard-' + main.out.permissionDecision, 'guard-deny']);
    for (const r of logged) {
      expect(Number.isInteger(r.ms), JSON.stringify(r)).toBe(true);
      expect(r.ms).toBeGreaterThan(0);
      // The hook's own run time, inside the run measured above: the same regression, the same margin.
      expect(r.ms).toBeLessThan(4000);
    }
  }, 60_000);

  it('a budget spent before git could answer is never a silent pass: a deny with the retry line, a question for a push', () => {
    const p = project();
    // 1 ms: spent before the first git call. `git status` has no finding of its own, so before HOLE-1 it passed silently.
    // PERM-12D (owner 15.12): a line that is no push, deploy, gh call or override is denied with one line, no dialog.
    const main = p.hook('git status', 1);
    expect(main.out?.permissionDecision).toBe('deny');
    expect(main.out.permissionDecisionReason).toContain('Guard timed out, run the same command again.');
    expect(main.out.permissionDecisionReason).toContain('ran out of its 1 ms time budget in git rev-parse');
    // A push line keeps its question (or a fail-closed deny from a cut-off file check, as in the test above); the pure
    // split is locked in tests/orchestrator/lib/__tests__/approvalAsk.test.ts (PERM-12D: timeBudgetAnswer).
  }, 60_000);

  it('with time to spare the answer is the plain verdict; an override above 25 s keeps 25 s', () => {
    const p = project();
    // 60 s asked for, 25 s given (HOOK-TIMEOUT; 8 s before): gh is cut off at its own 4 s, inside the budget, so the
    // answer is the plain verdict. Only on a machine too busy to finish in 25 s does the budget text appear, and then it
    // says 25 s, never 60.
    const main = p.hook('git push origin main', 60_000);
    const reason = String(main.out?.permissionDecisionReason);
    expect(main.out?.permissionDecision, reason).toBe('ask');
    expect(reason).toContain('push-check');
    if (reason.includes('time budget')) expect(reason).toContain('ran out of its 25 s time budget');
    else expect(reason).toContain('push-check says BLOCKED for main at');
    expect(reason).not.toContain('60 s');
    // A command the guard does not read needs no git, so even a spent budget says nothing.
    expect(p.hook('echo hello', 1).out).toBeNull();
  }, 60_000);

  it('a run that decides nothing writes a guard-slow row only past the slow threshold (HOOK-TIMEOUT)', () => {
    const p = project();
    // Under vitest the threshold is off unless QUEUE_GUARD_SLOW_MS sets it: a quiet pass writes nothing.
    expect(p.hook('echo hello').out).toBeNull();
    expect(p.rows()).toEqual([]);
    // 1 ms: every run is slow. The quiet pass still answers nothing; its row says how long it took, never the command.
    expect(p.hook('echo hello', undefined, {}, { QUEUE_GUARD_SLOW_MS: '1' }).out).toBeNull();
    const slow = p.rows();
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatchObject({ wave: 'guard', event: 'guard-slow', guard: 'push', rule: 'pass', agent_type: 'main' });
    expect(Number.isInteger(slow[0].ms)).toBe(true);
    expect(JSON.stringify(slow[0])).not.toContain('hello');
    // A high threshold: a quick pass is not slow, so no row.
    expect(p.hook('echo hello', undefined, {}, { QUEUE_GUARD_SLOW_MS: '600000' }).out).toBeNull();
    expect(p.rows()).toHaveLength(1);
    // A decision has its own row (with ms), never a second slow row.
    const agent = p.hook('git push origin main', undefined, p.agent, { QUEUE_GUARD_SLOW_MS: '1' });
    expect(agent.out?.permissionDecision).toBe('deny');
    const after = p.rows();
    expect(after.map((r) => r.event)).toEqual(['guard-slow', 'guard-deny']);
    expect(Number.isInteger(after[1].ms)).toBe(true);
  }, 60_000);
});

const PE = createRequire(import.meta.url)(path.resolve(HOOK, '..', 'lib', 'prepushEvidence.js'));

/**
 * E2E-DEFERRED-1: a queue project like project() above, with `config` merged into queue.config.json and a gh stand-in
 * that answers at once with no CI runs. `hook(command, extra, more)` runs the hook once and gives its decision and reason.
 */
function prepushProject(config: Record<string, unknown>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-push-prepush-'));
  temporary.push(root);
  const dir = path.join(root, 'work');
  const bare = path.join(root, 'remote.git');
  fs.mkdirSync(dir);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepoWithOrigin(dir, bare, { branch: 'main', files: { 'README.md': 'README.md 1\n' }, message: 'start' });
  g(['checkout', '-q', '-B', 'queue/A-1']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  g(['add', '--', 'a.txt']);
  g(['commit', '-q', '-m', 'feat: A-1']);
  g(['checkout', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '--no-edit', 'queue/A-1']);
  g(['remote', 'set-url', 'origin', 'https://github.com/acme/app.git']);
  const tip = g(['rev-parse', 'main']);
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(dir, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', ...config }));
  const fake = path.join(root, 'fake-gh');
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, 'gh.mjs'), "process.stdout.write('[]');\n");
  const hook = (command: string, extra: object = {}, more: Record<string, string | undefined> = {}) => {
    const env = cleanEnv({
      QUEUE_ROOT: dir,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: dir,
      QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
      QUEUE_CI_GH: path.join(fake, 'gh.mjs'),
      QUEUE_SECRET_SCANNER: 'builtin',
      ...more,
    });
    const r = runNode(HOOK, [], { input: JSON.stringify({ tool_input: { command }, cwd: dir, ...extra }), env, timeoutMs: 40_000 });
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
    return { decision: out?.permissionDecision ?? null, reason: String(out?.permissionDecisionReason ?? '') };
  };
  return { root, data, tip, hook };
}

describe('E2E-DEFERRED-1: the push guard reads the pre-push record into push-check verdict (tipState + blockedTexts)', () => {
  // ciProof on and push.prepush set; the full gate question off, so the pre-push record is the only blocker.
  const config = {
    push: { controlsWarning: false, ownerAsk: false, minTasks: 1, fullGateAsk: false, ciProof: true, ciProofWorkflows: ['CI'], prepush: 'npm run prepush' },
    gates: { full: ['node -e "process.exit(0)"'] },
    // An agent with the queue rules off may push the base, so it reaches push-check's verdict.
    agentGuard: { enabled: true, queueRules: false },
  };
  const agent = { agent_type: 'general-purpose', agent_id: 'a1' };

  it('no record: the main session gets the push-verdict ask, an agent the deny, both with the fix line', () => {
    const p = prepushProject(config);
    const tip8 = p.tip.slice(0, 8);
    const main = p.hook('git push origin main');
    expect(main.decision, main.reason).toBe('ask');
    expect(main.reason).toContain(`push-check says BLOCKED for main at ${p.tip.slice(0, 7)}`);
    expect(main.reason).toContain(`pre-push: no run recorded for ${tip8}; run ravenseat prepush on the tip (it runs npm run prepush)`);
    expect(main.reason).toContain('Say yes only if you mean to push past it.');

    const sub = p.hook('git push origin main', agent);
    expect(sub.decision, sub.reason).toBe('deny');
    expect(sub.reason).toContain(`pre-push: no run recorded for ${tip8}`);
    expect(sub.reason).toContain('An agent never pushes past push-check');
  }, 60_000);

  it('a record of another tip blocks the same way; a green record of exactly the tip adds nothing', () => {
    const p = prepushProject(config);
    PE.write(p.data, { sha: 'b'.repeat(40), ok: true, exit: 0, command: 'npm run prepush', sec: 12 });
    const stale = p.hook('git push origin main');
    expect(stale.decision, stale.reason).toBe('ask');
    expect(stale.reason).toContain(`pre-push: the last run was on bbbbbbbb, not on the tip ${p.tip.slice(0, 8)}`);
    const sub = p.hook('git push origin main', agent);
    expect(sub.decision, sub.reason).toBe('deny');
    expect(sub.reason).toContain('pre-push: the last run was on bbbbbbbb');

    PE.write(p.data, { sha: p.tip, ok: true, exit: 0, command: 'npm run prepush', sec: 12 });
    const green = p.hook('git push origin main');
    expect(green.reason).not.toContain('pre-push:');
    expect(green.reason).not.toContain('push-check says BLOCKED');
    const greenAgent = p.hook('git push origin main', agent);
    expect(greenAgent.reason).not.toContain('pre-push:');
    expect(greenAgent.reason).not.toContain('An agent never pushes past push-check');
  }, 60_000);
});

describe('E2E-DEFERRED-1: an allow found after a budgeted step ran out is not kept (keepsDecisionAfterBudget)', () => {
  // The owner's latest chat line names git, so the guard reads the line as one that can hit and asks git for the branch:
  // a budgeted step. With approvals.ask off, the owner call on that line is the guard's own owner-line allow.
  const line = 'yes, git the limit to 3';
  const command = `ravenseat limit maxConcurrent 3 --by owner --owner-said "${line}"`;
  const permissions = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: true, checkpoints: true, tests: true };
  // A fresh project per run: the owner line passes each call once.
  const run = (budget?: string) => {
    const p = prepushProject({ approvals: { ask: false }, permissions });
    const transcript = path.join(p.root, 'session.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: 'u-1', origin: { kind: 'human' }, message: { role: 'user', content: line } })}\n`);
    return p.hook(command, { permission_mode: 'default', transcript_path: transcript }, { QUEUE_PUSH_GUARD_BUDGET_MS: budget });
  };

  it('with time to spare the owner line is the allow; a 1 ms budget spent in git gives the time-budget answer instead', () => {
    const spare = run();
    expect(spare.decision, spare.reason).toBe('allow');
    expect(spare.reason).toContain("The owner's latest chat message");
    expect(spare.reason).not.toContain('time budget');

    const spent = run('1');
    expect(spent.decision, spent.reason).not.toBe('allow');
    expect(['ask', 'deny']).toContain(spent.decision);
    expect(spent.reason).toContain('ran out of its 1 ms time budget in git rev-parse');
    expect(spent.reason).not.toContain("The owner's latest chat message");
  }, 60_000);
});
