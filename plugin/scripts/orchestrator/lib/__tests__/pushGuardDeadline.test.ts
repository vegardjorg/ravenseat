// =============================================================
// pushGuardDeadline.test.ts: the push guard hook keeps one time budget below its 10 s hook timeout (HOLE-1).
//
// Why: hooks/hooks.json gives hook-push-guard.mjs 10 s and `"onFailure": "block"`. gh (the CI proof, up to 4 s), the
// secret scan (up to 6 s) and git calls with no timeout ran one after another, so a slow checkout could pass 10 s;
// Claude Code then kills the hook and refuses the call with no reason the user can act on. The hook now gives every
// call only what is left of one budget (8 s; QUEUE_PUSH_GUARD_BUDGET_MS makes it shorter for the tests) and, when it
// runs out, answers with the reason: ask for the main session, deny for a queue agent.
//
// Locks: with a gh stand-in that never answers and a short budget, the hook answers within the budget (not after gh's
// own 4 s) and names the budget and the step; a run with time to spare says nothing about the budget; a budget
// override can only shorten it.
//
// The git parts run against a TEMPORARY repo with a bare remote in os.tmpdir() (never the main repo, never git config).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

const HOOK = path.resolve(__dirname, '..', '..', 'hook-push-guard.mjs');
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
  fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify({ tasks: [], projects: {} }));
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
  const env = (budget?: number) =>
    cleanEnv({
      QUEUE_ROOT: dir,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: dir,
      QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
      QUEUE_CI_GH: path.join(fake, 'gh.mjs'),
      QUEUE_SECRET_SCANNER: 'builtin',
      QUEUE_PUSH_GUARD_BUDGET_MS: budget === undefined ? undefined : String(budget),
    });
  const hook = (command: string, budget?: number, extra: object = {}) => {
    const r = runNode(HOOK, [], { input: JSON.stringify({ tool_input: { command }, cwd: dir, ...extra }), env: env(budget), timeoutMs: 30_000 });
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    return { ms: r.ms, out: r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null };
  };
  return { hook, agent: { agent_type: 'general-purpose', agent_id: 'a1' } };
}

describe('the push guard hook keeps one time budget (HOLE-1)', () => {
  it('a gh that never answers is cut off at the budget, and the answer names the budget and the step', () => {
    const p = project();
    // 2 s budget: before HOLE-1 the hook waited gh's own 4 s, whatever the budget. On a busy machine the budget may run
    // out in a git call before gh is asked; the answer names that step instead.
    const main = p.hook('git push origin main', 2000);
    const reason = String(main.out?.permissionDecisionReason);
    expect(reason).toMatch(/ran out of its 2 s time budget in (gh \(the CI proof\)|git [a-z-]+)/);
    expect(reason).toContain('Nothing has run. Try again');
    // Cut off at gh: a question. Cut off earlier, the check of the files the commits carry may be the one that could
    // not run, and that check fails closed (ARK-1 T2), so a deny is right there too.
    if (reason.includes('in gh (the CI proof)')) expect(main.out.permissionDecision, reason).toBe('ask');
    else expect(['ask', 'deny'], reason).toContain(main.out.permissionDecision);
    // The budget counts from node's start; the 4 s gh limit is never reached.
    expect(main.ms).toBeLessThan(3800);

    const agent = p.hook('git push origin main', 2000, p.agent);
    expect(agent.out?.permissionDecision).toBe('deny');
    expect(agent.out.permissionDecisionReason).toContain('time budget');
    expect(agent.ms).toBeLessThan(3800);
  }, 60_000);

  it('a budget spent before git could answer is an explicit question, never a silent pass', () => {
    const p = project();
    // 1 ms: spent before the first git call. `git status` has no finding of its own, so before HOLE-1 it passed silently.
    const main = p.hook('git status', 1);
    expect(main.out?.permissionDecision).toBe('ask');
    expect(main.out.permissionDecisionReason).toContain('ran out of its 1 ms time budget in git rev-parse');
  }, 60_000);

  it('with time to spare the answer says nothing about the budget, and the hook stays under its 10 s', () => {
    const p = project();
    // The default 8 s: gh is cut off at its own 4 s, well inside the budget, so the answer is the plain verdict.
    const main = p.hook('git push origin main');
    expect(main.out?.permissionDecision, main.out?.permissionDecisionReason).toBe('ask');
    expect(main.out.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect(main.out.permissionDecisionReason).not.toContain('time budget');
    expect(main.ms).toBeLessThan(10_000);
    // A command the guard does not read needs no git and no budget.
    expect(p.hook('echo hello', 1).out).toBeNull();
  }, 60_000);

  it('an override can only shorten the budget: a value above 8 s keeps 8 s', () => {
    const p = project();
    const main = p.hook('git push origin main', 60_000);
    expect(main.out.permissionDecisionReason).not.toContain('time budget');
    expect(main.ms).toBeLessThan(10_000);
  }, 60_000);
});
