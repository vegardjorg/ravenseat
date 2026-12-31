// =============================================================
// prFlow.test.ts: merge.deliver "pull-request" (cli/merge/pullRequest.mjs, lib/pullRequest.js): `ravenseat merge <id>`
// sends one queue branch and opens one pull request. A real push to a local bare repo behind a GitHub-looking origin and
// a stand-in for gh (helpers/prTeam.ts). Never the network. What comes after it is in prFlowFinish.test.ts.
// =============================================================
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startOnce } from './fixtures/gitTemplate';
import { runNode } from './helpers/runNode';
import { ORCH, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { loopTurn, nothingSent, team } from './helpers/prTeam';
import { settingRoutes } from '../../../plugin/scripts/orchestrator/queue-board/api/settings.mjs';

const require = createRequire(import.meta.url);
const PRF = require('../../../plugin/scripts/orchestrator/lib/pullRequest.js');
const AP = require('../../../plugin/scripts/orchestrator/lib/autoPush.js');
const GO = require('../../../plugin/scripts/orchestrator/lib/ghOutbound.js');
const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');

registerTempCleanup();

/** A team project whose task A is committed and received; done for real once per file (startOnce). */
function delivered() {
  const t = team();
  startOnce('delivered', t.folder, () => (t.commitOk(), t.receive(2)));
  return t;
}

describe('merge.deliver pull-request (E2E: a real push to a local bare repo)', () => {
  it('sends the branch, opens one ready pull request, and a second run or a fix round never opens another', async () => {
    const t = delivered();
    const base = t.remote().develop;
    const local = t.g(['rev-parse', 'develop']);
    const r = t.merge1();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('PULL REQUEST OPENED A: https://github.com/acme/tool/pull/7');
    expect(t.remote()).toEqual({ develop: base, 'queue/A': t.tip() });
    expect(t.g(['rev-parse', 'develop'])).toBe(local);
    const [create] = t.creates();
    expect(create.slice(0, 8)).toEqual(['pr', 'create', '--repo', 'acme/tool', '--base', 'develop', '--head', 'queue/A']);
    expect(create).not.toContain('--draft');
    expect(create.at(-1)).toContain(`quick gates: green on ${t.tip().slice(0, 7)}`);
    expect(create.at(-1)).not.toContain(t.folder);
    expect(t.find()).toMatchObject({ status: 'review', pr: { number: 7, repo: 'acme/tool', head: t.tip(), state: 'open' } });

    const again = t.merge1();
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('ALREADY OPEN');
    await loopTurn();
    // An unattended tick leaves it alone, also when the team has merged it.
    t.setGh({ prs: [] });
    const looks = t.ghCalls().length;
    const tick = t.run('run', '--once', '--auto-merge', '--no-launch');
    expect(tick.out).toContain('HELD A: its newest commit is already in its pull request https://github.com/acme/tool/pull/7');
    expect(tick.out).toContain('merged 0');
    expect(tick.out).not.toContain('error:');
    expect(t.ghCalls()).toHaveLength(looks);
    t.setGh({ prs: [{ number: 7, url: 'https://github.com/acme/tool/pull/7' }] });

    await loopTurn();
    t.commit('lib/A.ts', 'export const a = 2;\n');
    t.receive(3);
    const fixed = t.merge1();
    expect(fixed.code, fixed.out).toBe(0);
    expect(fixed.out).toContain('PULL REQUEST UPDATED A');
    expect(t.remote()).toEqual({ develop: base, 'queue/A': t.tip() });
    expect(t.find()).toMatchObject({ pr: { number: 7, head: t.tip() } });
    expect(t.creates()).toHaveLength(1);
    // It never merges one: gh is only asked to look and to create.
    expect([...new Set(t.ghCalls().map((c) => c.slice(0, 2).join(' ')))].sort()).toEqual(['pr create', 'pr list', 'pr view', 'repo view']);
  });

  // e2e-ok: the gate text in the pull request shows only through the real `merge` command.
  it('runs the gates receive deferred, and says so when they did not finish or were red and the owner sent it anyway', async () => {
    const t = team();
    const body = () => t.creates().at(-1)?.at(-1) ?? '';
    /** The next run opens a pull request again, on a new commit of the same task. */
    const fresh = (n: number, config: Record<string, unknown>) => {
      const q = t.queue();
      delete q.tasks[0].pr;
      t.setQueue(q);
      t.setGh({ prs: [] });
      t.commit('lib/A.ts', `export const a = ${n};\n`);
      t.configure(config);
      return t.receive(n);
    };
    const receiveChecks = { wideProbe: `node -e "console.log('FULL: fake')"` };
    t.commitOk();
    expect(fresh(3, { receiveChecks })).toContain('GATE DEFERRED');
    const later = t.merge1();
    expect(later.code, later.out).toBe(0);
    expect(later.out).not.toContain('was deferred at receive');
    expect(body()).toContain(`quick gates: green on ${t.tip().slice(0, 7)}`);

    await loopTurn();
    fresh(4, { receiveChecks, gates: { quick: ['node -e "setTimeout(() => {}, 60000)"'] }, baseGate: { enabled: false, timeoutSec: 2 } });
    const slow = t.merge1();
    expect(slow.code, slow.out).toBe(0);
    expect(body()).toContain('stopped at the time limit');
    expect(body()).not.toContain('green');

    await loopTurn();
    // Red last: a red receive hands the branch to a new agent. Nothing is sent without the owner's word.
    const sent = t.tip();
    fresh(5, { gates: { quick: ['node -e "process.exit(1)"'] } });
    const red = t.merge1();
    expect(red.code).not.toBe(0);
    expect(red.out).toContain('--force-red-gate');
    expect(t.remote()['queue/A']).toBe(sent);
    expect(t.creates()).toHaveLength(2);
    const forced = t.merge1('--force-red-gate');
    expect(forced.code, forced.out).toBe(0);
    expect(t.remote()['queue/A']).toBe(t.tip());
    expect(body()).toContain("RED, sent on the owner's word");
  });

  it('goes on after a run that sent the branch and opened nothing', () => {
    const t = delivered();
    t.setGh({ prs: [], createFails: true });
    const r = t.merge1();
    expect(r.code).toBe(1);
    expect(r.out).toContain('queue/A is sent, but no pull request is recorded yet');
    expect(t.find()).toMatchObject({ status: 'review' });
    t.setGh({ prs: [] });
    const again = t.merge1();
    expect(again.code, again.out).toBe(0);
    expect(t.find()).toMatchObject({ pr: { number: 7, head: t.tip() } });
  });

  it('keeps a commit that is only on local main out of the pull request', () => {
    const t = team();
    t.commitOk();
    t.commit('local-only.txt', 'not for the team\n', t.repo);
    const mine = t.g(['rev-parse', 'develop']);
    const base = t.remote().develop;
    t.receive(2);
    // The branch took the local base in: its commits would be in the pull request.
    const clean = t.tip();
    t.g(['merge', '-q', '--no-edit', 'develop'], t.worktree);
    t.receive(3);
    const r = t.merge1();
    expect(r.code).toBe(1);
    expect(r.out).toContain('carries 1 commit(s) that are only on your local develop');
    nothingSent(t, base);
    // Without them it goes out, and the local commit stays here.
    t.g(['reset', '-q', '--hard', clean], t.worktree);
    t.receive(2);
    const ok = t.merge1();
    expect(ok.code, ok.out).toBe(0);
    expect(() => t.git(['--git-dir', t.bare, 'cat-file', '-e', mine])).toThrow();
  });

  it('starts a new track from the remote base, not from a local main that is ahead', () => {
    const t = team();
    t.commit('local-only.txt', 'not for the team\n', t.repo);
    const wt = path.join(t.folder, 'wt-B');
    t.g(['worktree', 'add', '-q', '--detach', wt, 'develop']);
    const r = runNode(path.join(ORCH, 'prepare-track.mjs'), ['B', '--branch', 'queue/B', '--scratchpad', t.scratch], { env: t.env, cwd: wt });
    expect(t.g(['rev-parse', 'queue/B']), `${r.stdout}${r.stderr}`).toBe(t.remote().develop);
    expect(t.g(['rev-parse', '--abbrev-ref', 'HEAD'], wt)).toBe('queue/B');
  });

  it('sends nothing for a secret in a commit, until the owner says it is a false alarm', async () => {
    const t = team();
    t.commitOk();
    const base = t.remote().develop;
    // Also one that a later commit takes out again.
    t.commit('lib/A.ts', `export const a = '${['ghp', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5'].join('_')}';\n`);
    t.commit('lib/A.ts', 'export const a = 3;\n');
    t.receive(4);
    const secret = t.merge1();
    expect(secret.code).not.toBe(0);
    expect(secret.out).toContain('possible secret(s) in its commits');
    nothingSent(t, base);
    const leaky = t.tip();
    const code = /secret [0-9a-f]{12}/.exec(secret.out)?.[0] ?? 'none';
    // The question is ready to ask, as the push guard takes a plain yes to it (ownerGuardNoDialog.test.ts).
    expect(secret.out).toContain(`"Is the possible secret in A (${code}) a false alarm?"`);
    const yes = (reading: string) => ['--allow-secret', '--by', 'owner', '--owner-said', 'it is a test value', '--reading', reading];
    // No yes: the flag alone, a line that does not name what was shown, and the right line from someone else.
    const notByOwner = yes(`${code}: a false alarm`).filter((x) => x !== '--by' && x !== 'owner');
    for (const args of [['--allow-secret'], yes('a false alarm'), yes('secret 000000000000: a false alarm'), notByOwner]) {
      await loopTurn();
      const no = t.merge1(...args);
      expect(no.code, args.join(' ')).not.toBe(0);
      expect(no.out).toContain('possible secret(s) in its commits');
      nothingSent(t, base);
    }
    await loopTurn();
    // The owner's yes to that false alarm sends that commit, also when the run stops later, and no other commit.
    t.configure({ secretScan: { atReceive: true } });
    t.receive(4);
    expect(t.find().secret_found).toBeTruthy();
    t.setGh({ prs: [], createFails: true });
    expect(t.merge1(...yes(`${code}: a false alarm`)).out).toContain('queue/A is sent, but no pull request is recorded yet');
    expect(fs.readFileSync(path.join(t.folder, 'times.jsonl'), 'utf8')).toContain('"secret-overridden"');
    t.setGh({ prs: [] });
    await loopTurn();
    const allowed = t.merge1();
    expect(allowed.code, allowed.out).toBe(0);
    expect(t.remote()).toEqual({ develop: base, 'queue/A': leaky });
    expect(t.find().secret_found ?? null).toBeNull();
    t.commit('lib/A.ts', 'export const a = 4;\n');
    t.receive(5);
    const next = t.merge1(...yes(`${code}: a false alarm`));
    expect(next.code).not.toBe(0);
    expect(next.out).toContain('possible secret(s) in its commits');
    expect(t.remote()).toEqual({ develop: base, 'queue/A': leaky });
  });

  it('sends nothing when a guard stops it, the secret scan or gh gives no answer, or the remote can not be reached', async () => {
    const t = team();
    t.commitOk();
    const base = t.remote().develop;
    const start = t.tip();
    // Ownership: a protected file that is not the task's.
    t.commit('.github/workflows/ci.yml', 'on: push\n');
    t.receive(3);
    const guard = t.merge1();
    expect(guard.code).not.toBe(0);
    expect(guard.out).toContain('the merge guards stopped it');
    nothingSent(t, base);
    await loopTurn();
    // A scan that can not finish is no clean scan.
    t.g(['reset', '-q', '--hard', start], t.worktree);
    t.receive(2);
    t.configure({ secretScan: { timeoutMs: 1 } });
    const cut = t.merge1();
    t.configure({});
    expect(cut.code).not.toBe(0);
    expect(cut.out).toContain('the secret scan did not finish');
    nothingSent(t, base);
    await loopTurn();
    // gh is not there: said before the branch is sent.
    t.setGh({ prs: [], missing: true });
    const noGh = t.merge1();
    expect(noGh.code).toBe(1);
    expect(noGh.out).toContain('Fix:');
    nothingSent(t, base);
    // Offline.
    t.setGh({ prs: [] });
    fs.renameSync(t.bare, `${t.bare}.away`);
    const offline = t.merge1();
    fs.renameSync(`${t.bare}.away`, t.bare);
    expect(offline.code).toBe(1);
    expect(offline.out).toContain('origin/develop could not be fetched');
    nothingSent(t, base);
  });

  it('sends nothing for a migration, a PARTIAL delivery or wiring it can not place, nor for a hotspot or a file another active task owns', async () => {
    const t = team({ hotspots: ['src/routes.ts'], migrations: { folder: 'db/migrations' } });
    t.commitOk();
    const base = t.remote().develop;
    const start = t.tip();
    t.receive(2);
    const ready = t.queue();
    const rows: [object, string][] = [
      [{ migr_block: 3600 }, 'database migration'],
      [{ delivered_partial: '2026-01-01T00:00:00.000Z' }, 'PARTIAL delivery'],
      [{ wiring: [{ id: 'W1', status: 'open', file: 'src/a.ts', text: 'add the route' }] }, 'the wiring could not be put on queue/A'],
    ];
    for (const [fields, words] of rows) {
      t.setQueue({ ...ready, tasks: [{ ...ready.tasks[0], ...fields }] });
      const r = t.merge1();
      expect(r.code, words).toBe(1);
      expect(r.out).toContain(words);
      nothingSent(t, base);
    }
    await loopTurn();
    t.setQueue(ready);
    t.commit('db/migrations/0001_a.sql', 'select 1;\n');
    t.receive(3);
    expect(t.merge1().out).toContain('database migration');
    nothingSent(t, base);
    t.g(['reset', '-q', '--hard', start], t.worktree);

    t.commit('src/routes.ts', 'export const routes = [];\n');
    t.receive(3);
    await loopTurn();
    const hot = t.merge1();
    expect(hot.code).not.toBe(0);
    expect(hot.out).toContain('HOTSPOT: queue/A changes shared config that was not agreed');
    expect(hot.out).toContain('the merge guards stopped it');
    nothingSent(t, base);

    t.g(['reset', '-q', '--hard', start], t.worktree);
    const q = t.queue();
    q.tasks.push({ ...q.tasks[0], id: 'B', title: 'Task B', domain: 'dom-B', status: 'running', branch: 'queue/B', owned_files: ['lib/B.ts'] });
    t.setQueue(q);
    t.commit('lib/B.ts', 'export const b = 1;\n');
    t.receive(3);
    await loopTurn();
    const owned = t.merge1();
    expect(owned.code).not.toBe(0);
    expect(owned.out).toContain('lib/B.ts  (owned by B)');
    expect(owned.out).toContain('the merge guards stopped it');
    nothingSent(t, base);
  });

  it('settings set refuses the pair with an automatic push, both ways, and a remote that is not on GitHub', async () => {
    const t = team({}, { deliver: 'local' });
    const file = path.join(t.folder, 'queue.config.json');
    /** Refused with `words`, and the config file is byte for byte as it was. */
    const refused = (args: string[], words: string) => {
      const before = fs.readFileSync(file, 'utf8');
      const r = t.run('settings', 'set', ...args);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toContain(words);
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
    };
    t.configure({ push: { mode: 'threshold' } });
    refused(['merge.deliver', 'pull-request'], 'does not go with push.mode threshold');
    t.configure({});
    t.g(['remote', 'set-url', 'origin', 'https://gitlab.com/acme/tool.git']);
    refused(['merge.deliver', 'pull-request'], 'needs a GitHub repo as the remote "origin"');
    t.g(['remote', 'set-url', 'origin', 'git@github.com:acme/tool.git']);
    await loopTurn();
    // Turning it on needs the owner's one line, which goes in the time log; off again needs none.
    refused(['merge.deliver', 'pull-request'], 'needs one chat line');
    refused(['merge.deliver', 'pull-request', '--i-understand', '--by', 'owner'], 'needs one chat line');
    const turnOn = () => t.run('settings', 'set', 'merge.deliver', 'pull-request', '--by', 'owner', '--owner-said', 'open a pull request per task');
    const set = () => JSON.parse(fs.readFileSync(file, 'utf8')).merge.deliver;
    const on = turnOn();
    expect(on.code, on.out).toBe(0);
    expect(set()).toBe('pull-request');
    const weakened = fs.readFileSync(path.join(t.folder, 'times.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"setting-weakened"'));
    expect(JSON.parse(weakened.at(-1) ?? '{}')).toMatchObject({ key: 'merge.deliver', to: 'pull-request', by: 'owner', said: 'open a pull request per task' });
    const off = t.run('settings', 'set', 'merge.deliver', 'local');
    expect(off.code, off.out).toBe(0);
    expect(set()).toBe('local');
    expect(turnOn().code).toBe(0);
    refused(['push.mode', 'per-merge', '--by', 'owner', '--owner-said', 'push after each merge'], 'does not go with push.mode per-merge');
  });

  it("shows the remote's own words when it refuses the branch", () => {
    const t = delivered();
    const base = t.remote().develop;
    fs.writeFileSync(path.join(t.bare, 'hooks', 'update'), '#!/bin/sh\necho "queue branches are not allowed here"\nexit 1\n', { mode: 0o755 });
    const r = t.merge1();
    expect(r.code).toBe(1);
    expect(r.out).toContain('origin refused queue/A');
    nothingSent(t, base);
  });

  it('refuses merge --batch there', () => {
    const t = team();
    const batch = t.run('merge', '--batch');
    expect(batch.code).toBe(1);
    expect(batch.out).toContain('merge --batch merges locally');
  });

  it('with the setting off merges locally as today, also a task whose pull request is still open', () => {
    const t = team({}, { deliver: 'local' });
    t.commitOk();
    t.receive(2);
    const q = t.queue();
    q.tasks[0].pr = PRF.prRecord(null, { number: 7, url: 'https://github.com/acme/tool/pull/7', repo: 'acme/tool', head: 'x', now: '2026-01-01T00:00:00.000Z' });
    t.setQueue(q);
    const base = t.remote().develop;
    const r = t.merge1();
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('/pull/7 is still open on GitHub');
    // The runner stand-in does the merge for real and only logs the steps after it.
    expect(t.stepsRun()).toEqual(expect.arrayContaining(['merge', 'done']));
    expect(t.g(['branch', '--contains', t.tip(), '--format=%(refname:short)'])).toContain('develop');
    expect(t.remote()).toEqual({ develop: base });
    expect(t.ghCalls()).toEqual([]);
  });
});

describe('lib/pullRequest.js', () => {
  const on = { baseBranch: 'main', merge: { deliver: 'pull-request' } };

  it('measures against the remote base only when it is on', () => {
    expect(PRF.trackBaseOf({ baseBranch: 'main' })).toBe('main');
    expect(PRF.trackBaseOf(on)).toBe('refs/remotes/origin/main');
    expect(PRF.trackBaseOf({ ...on, remote: 'up' })).toBe('refs/remotes/up/main');
  });

  it('refuses the pair with an automatic push, a misspelt value, and a repo that is not on GitHub', () => {
    for (const mode of ['threshold', 'per-merge']) {
      expect(PRF.configStop({ ...on, push: { mode } })).toContain(`push.mode ${mode}`);
      expect(PRF.settingRefusal({ key: 'push.mode', value: mode, cfg: on, repo: 'a/b' })).toContain('Nothing was changed');
    }
    expect(PRF.configStop({ ...on, push: { mode: 'owner' } })).toBeNull();
    expect(PRF.configStop({ merge: { deliver: 'pull_request' } })).toContain('not one of');
    expect(PRF.settingRefusal({ key: PRF.KEY, value: 'pull-request', cfg: { baseBranch: 'main' }, repo: null })).toContain('needs a GitHub repo');
    expect(PRF.settingRefusal({ key: PRF.KEY, value: 'pull-request', cfg: { baseBranch: 'main' }, repo: 'a/b' })).toBeNull();
  });

  it('the board turns it on with the finished warning as the owner line, as for push.mode', async () => {
    const calls: string[][] = [];
    const c = { no: (m: string) => m, queueNow: () => ({ limits: {} }), run: async (args: string[]) => calls.push(args) };
    await settingRoutes({ weakenCheck: () => null, needsWeakenConfirm: () => true }).setting({ key: PRF.KEY, value: 'pull-request', confirm: 'weaken' }, c);
    expect(calls).toEqual([['settings', 'set', PRF.KEY, 'pull-request', '--i-understand', '--by', 'owner', '--owner-said', "chose pull-request in the board's Settings"]]);
  });

  it('stops a migration and a PARTIAL delivery', () => {
    const o = { id: 'A' };
    expect(PRF.taskStop(o)).toBeNull();
    expect(PRF.taskStop(o, { migrations: true })).toContain('database migration');
    expect(PRF.taskStop({ ...o, delivered_partial: 'x' })).toContain('PARTIAL');
  });

  it('keeps when the pull request was opened, and starts the checks over on a new commit', () => {
    const first = PRF.prRecord(null, { number: 7, url: 'u', repo: 'a/b', head: 'h1', now: 't1' });
    const next = PRF.prRecord({ ...first, checks: 'green', decision: 'APPROVED' }, { number: 7, url: 'u', repo: 'a/b', head: 'h2', now: 't2' });
    expect(next).toMatchObject({ head: 'h2', opened_at: 't1', checked_at: 't2', checks: null, decision: null });
    expect(PRF.isSent({ pr: next }, 'h2')).toBe(true);
    expect(PRF.isSent({ pr: next }, 'h3')).toBe(false);
    // Closed unmerged: the same commit has nothing new either, so no unattended run tries it again.
    expect(PRF.isSent({ pr: { ...next, state: 'closed' } }, 'h2')).toBe(true);
    expect(PRF.isSent({ pr: { ...next, state: 'merged' } }, 'h2')).toBe(false);
    expect(PRF.isSent({ pr: { ...next, delivered: 'h0' } }, 'h0')).toBe(true);
  });

  it('gives a task with an open pull request no review slot', () => {
    const tasks = ['A', 'B'].map((id) => ({ id, status: 'review', owned_files: [], ...(id === 'A' ? { pr: { state: 'open', head: 'h' } } : {}) }));
    expect(L.spaceUse({ limits: {}, tasks }).reviewIds).toEqual(['B']);
  });
});

describe('the push of one queue branch (lib/autoPush.js)', () => {
  const sha = 'a'.repeat(40);
  const x = { branch: 'queue/A', sha, prefix: 'queue/', never: ['main', null] };

  it('accepts its own argv and nothing else', () => {
    expect(AP.verifyBranchPushArgs(AP.branchPushArgs({ remote: 'origin', branch: 'queue/A', sha }), x).ok).toBe(true);
    const bad: [string, string[], object?][] = [
      ['the base', AP.branchPushArgs({ remote: 'origin', branch: 'main', sha }), { branch: 'main' }],
      ['a base with the prefix', AP.branchPushArgs({ remote: 'origin', branch: 'queue/main', sha }), { branch: 'queue/main', never: ['Queue/Main'] }],
      ['a forced refspec', ['push', 'origin', `+${sha}:refs/heads/queue/A`]],
      ['--force', ['push', '--force', 'origin', `${sha}:refs/heads/queue/A`]],
      ['--force-with-lease', ['push', '--force-with-lease', 'origin', `${sha}:refs/heads/queue/A`]],
      ['another target', ['push', 'origin', `${sha}:refs/heads/main`]],
      ['another commit', ['push', 'origin', `${'b'.repeat(40)}:refs/heads/queue/A`]],
      ['two branches', ['push', 'origin', `${sha}:refs/heads/queue/A`, 'main']],
      ['a delete', ['push', 'origin', ':refs/heads/queue/A']],
      ['all', ['push', '--all', 'origin']],
      ['no parser', AP.branchPushArgs({ remote: 'origin', branch: 'queue/A', sha }), { template: null }],
    ];
    for (const [what, argv, more] of bad) expect(AP.verifyBranchPushArgs(argv, { ...x, ...more }).ok, what).toBe(false);
  });

  it('refuses a name or commit that is not plain', () => {
    expect(() => AP.branchPushArgs({ remote: 'origin', branch: '--force', sha })).toThrow();
    expect(() => AP.branchPushArgs({ remote: '--exec=x', branch: 'queue/A', sha })).toThrow();
    expect(() => AP.branchPushArgs({ remote: 'origin', branch: 'queue/A', sha: 'HEAD' })).toThrow();
  });
});

describe('the text of a pull request (lib/ghOutbound.js taskPr)', () => {
  const o = { id: 'A-1', title: 'Search by name', subjects: ['feat: search'], fileCount: 2, tip: 'c'.repeat(40), base: 'main', gate: 'green', scan: () => [] };

  it('says what changed, how it was tested, the acceptance and the issue', () => {
    const { title, body } = GO.taskPr({ ...o, doneRan: true, acceptance: ['Search finds a name'], issue: 12 });
    expect(title).toBe('Search by name (A-1)');
    for (const part of ['What changed (2 file(s)):', 'feat: search', 'green on ccccccc', 'acceptance command: green', 'Search finds a name', 'Issue: #12']) expect(body).toContain(part);
  });

  it('leaves a line with a local path out, and never says green for gates that did not finish', () => {
    const { title, body } = GO.taskPr({ ...o, title: 'Fix D:\\work\\secret-client', subjects: ['feat: a', 'copy D:/work/x'], gate: 'unfinished' });
    expect(`${title}${body}`).not.toMatch(/D:/);
    expect(title).toBe('Task A-1');
    expect(body).toContain('1 line(s) left out');
    expect(body).toContain('stopped at the time limit');
    expect(body).not.toContain('green');
  });
});
