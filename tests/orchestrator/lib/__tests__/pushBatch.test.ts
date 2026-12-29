// =============================================================
// pushBatch.test.ts: the batch push threshold (lib/pushBatch.js, config().push).
//
// Locks: merged tasks are counted from the queue merge commits on <remote>/<baseBranch>..<baseBranch> (distinct ids,
// not commits), the hook end to end, and push-check's batch lines and JSON. The pure rules (setup, verdicts, the guard
// question, the next step, the workflow scan) are in pushBatch.unit.test.ts, in the unit pool (TEST-TOP-SLOW-1).
//
// The git parts run against TEMPORARY repos with a bare remote in os.tmpdir() (never the main repo, never git config:
// the identity is given with -c per command).
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import { copyRepo, copyRepoWithOrigin } from '../../__tests__/fixtures/gitTemplate';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as PB from '../../../../plugin/scripts/orchestrator/lib/pushBatch';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const G = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/commits.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
/**
 * spawnSync's result, without blocking the worker (TEST-HEAVY-1): each test builds its own temporary repos, so the
 * describes run concurrently and their hook, push-check and gates children run side by side. `input` goes to stdin.
 */
function spawnAsync(cmd: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input?: string; encoding?: string }) {
  const { input, encoding: _encoding, ...rest } = options;
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(cmd, args, { ...rest, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    child.on('error', (e) => resolve({ status: null, stdout, stderr: stderr + String(e) }));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (input != null) child.stdin?.end(input);
  });
}
// The tests wait on child processes, not on this worker's CPU: more of them at once than vitest's default 5. Read when
// the run starts, after this file is collected; reset by vitest after the file. LOAD-3 (owner 11.12): 6, not 32 (see
// queueBaseGate.test.ts: 32 at once in the heavy files reached about 575 node processes and 1 GB free). TESTRAM-1
// (owner 17.12): 3, not 6: each test is a chain of node processes, and 6 at once took too much memory.
vi.setConfig({ maxConcurrency: 3 });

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

/** A repo with a bare remote: main pushed once (the "last push"), then work on top with fixed committer times. */
function makeRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-push-batch-'));
  temporary.push(root);
  const bare = path.join(root, 'remote.git');
  const dir = path.join(root, 'work');
  fs.mkdirSync(dir);
  const g = (args: string[], env: Record<string, string> = {}, cwd = dir) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  let n = 0;
  // Times from a fixed start, one minute apart (the age tests pass `now` relative to them).
  const START = Date.parse('2026-09-01T10:00:00Z');
  const time = () => {
    n += 1;
    const d = new Date(START + n * 60_000).toISOString();
    return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d };
  };
  /** A commit the queue made itself (its trailer), or one from outside the queue with `trailer` ''. */
  const commit = (file: string, message: string, trailer = 'Queue: orchestrator') => {
    fs.writeFileSync(path.join(dir, file), `${file} ${n}\n`);
    g(['add', '--', file]);
    g(['commit', '-q', '-m', message, ...(trailer ? ['-m', trailer] : [])], time());
    return g(['rev-parse', 'HEAD']);
  };
  /** A queue merge the way merge-track.mjs makes it: queue/<id> with `commits` commits, `merge --no-ff --no-edit`. */
  const queueMerge = (id: string, commits = 2) => {
    g(['checkout', '-q', '-B', `queue/${id}`]);
    for (let i = 0; i < commits; i++) commit(`${id}-${i}.txt`, `feat: ${id} part ${i}`);
    g(['checkout', '-q', 'main']);
    g(['merge', '-q', '--no-ff', '--no-edit', `queue/${id}`], time());
    return g(['rev-parse', 'HEAD']);
  };
  // Note: initial README.md commit uses a fixed timestamp matching START + 1 min via copyRepoWithOrigin?
  // Because makeRepo's age tests pass `now` relative to START + n*60s on subsequent commits, README.md only needs to exist on origin/main.
  copyRepoWithOrigin(dir, bare, { branch: 'main', files: { 'README.md': 'README.md 1\n' }, message: 'start' });
  n = 1;
  const read = () => PB.readBatch(G.makeGit(dir), { from: 'origin/main', to: 'main', prefix: 'queue/' });
  return { root, dir, g, commit, queueMerge, read, START };
}

// ---- Against temporary repos with a bare remote ----------------------------------------------------------------------
describe('counting against a temporary repo', { concurrent: true, timeout: 240_000 }, () => {
  it('counts merged tasks (distinct ids) since the remote tip, commits as the secondary figure', async () => {
    const r = makeRepo();
    expect(r.read()).toMatchObject({ taskCount: 0, commits: 0, firstParent: 0 });
    r.queueMerge('A-1', 2);
    r.queueMerge('A-2', 3);
    r.commit('note.txt', 'chore: orchestrator note');
    // A task merged again after a fix round counts once.
    r.queueMerge('A-1', 1);
    const b = r.read();
    expect(b).toMatchObject({ tasks: ['A-2', 'A-1'], taskCount: 2, commits: 2 + 1 + 3 + 1 + 1 + 1 + 1, firstParent: 4 });
    expect(b?.tip).toBe(r.g(['rev-parse', 'main']));
    expect(b?.oldestAt).toBe(new Date(r.START + 4 * 60_000).toISOString());
    // After the push the batch is empty again.
    r.g(['push', '-q', 'origin', 'main']);
    expect(r.read()).toMatchObject({ taskCount: 0, commits: 0 });
    r.queueMerge('B-1', 1);
    expect(r.read()).toMatchObject({ tasks: ['B-1'], taskCount: 1, commits: 2 });
    // About 20 git calls against a temporary repo: a loaded Windows CI runner took 73 s, so this one gets 180 s.
  }, 240_000);
  it('null when the remote ref does not exist (no push yet)', async () => {
    const r = makeRepo();
    expect(PB.readBatch(G.makeGit(r.dir), { from: 'origin/nothing', to: 'main', prefix: 'queue/' })).toBeNull();
  }, 240_000);
});

/**
 * A queue project on a temporary repo: config, data folder (optionally base-health.json), env for the scripts. Push mode
 * threshold unless `push` names another: owner mode asks for the owner's word on every push of the base.
 */
function project(push: object, { red = false, extra = {} as Record<string, unknown> } = {}) {
  const r = makeRepo();
  const data = path.join(r.root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(r.dir, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', push: { controlsWarning: false, mode: 'threshold', ...push }, ...extra }));
  const env = {
    ...process.env,
    QUEUE_ROOT: r.dir,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: r.dir,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    // The local git user is the one who makes the commits here (ID), whatever this machine's git config says.
    GIT_AUTHOR_NAME: 'queue-test',
    GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
  };
  const markHealth = () => {
    const tip = r.g(['rev-parse', 'main']);
    fs.writeFileSync(
      path.join(data, 'base-health.json'),
      JSON.stringify({ current: { tip, branch: 'main', status: red ? 'red' : 'green', at: new Date().toISOString() }, history: [] }),
    );
  };
  const hook = async (command: string, extra: object = {}) => {
    const out = await spawnAsync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ tool_input: { command }, cwd: r.dir, ...extra }),
      encoding: 'utf8',
      env,
    });
    expect(out.status).toBe(0);
    return out.stdout ? JSON.parse(out.stdout).hookSpecificOutput : null;
  };
  const pushCheck = async (...args: string[]) => {
    const out = await spawnAsync(process.execPath, [path.join(ORCH, 'push-check.mjs'), ...args], { env, cwd: r.dir });
    return { code: out.status, out: `${out.stdout}${out.stderr}` };
  };
  /** gates.mjs as the orchestrator runs it (the main checkout unless `cwd` says otherwise). */
  const gates = (args: string[], cwd = r.dir) =>
    spawnAsync(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args], { env, cwd });
  return { ...r, data, env, markHealth, hook, pushCheck, gates };
}

/**
 * PUSH-WORD-ONLY-1: the owner's "push" in a main session transcript push-check reads (QUEUE_TRANSCRIPTS, a temporary
 * folder of this project), so push-check prints its push steps.
 */
function ownerWord(p: { root: string; env: NodeJS.ProcessEnv }) {
  const dir = path.join(p.root, 'transcripts');
  fs.mkdirSync(dir, { recursive: true });
  const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-owner-push', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content: 'push' } };
  fs.writeFileSync(path.join(dir, 'session.jsonl'), `${JSON.stringify(row)}\n`);
  p.env.QUEUE_TRANSCRIPTS = dir;
}

describe('the push guard hook', { concurrent: true, timeout: 240_000 }, () => {
  it('asks below minTasks with the count, lets through at the threshold', async () => {
    const p = project({ minTasks: 2 });
    p.queueMerge('A-1');
    const h = (await p.hook('git push origin main'));
    expect(h).toMatchObject({ permissionDecision: 'ask' });
    expect(h.permissionDecisionReason).toMatch(/^push-guard: 1 of 2 merged tasks since the last push .*push anyway\?$/);
    p.queueMerge('A-2');
    expect((await p.hook('git push origin main'))).toBeNull();
    // A track is never asked about the batch: it may not push at all (H1), so the hook denies it.
    p.g(['reset', '-q', '--hard', 'HEAD~1']);
    expect((await p.hook('git push origin main', { agent_type: 'track' }))?.permissionDecision).toBe('deny');
  }, 240_000);
  // PUSH-CHAT-1: the owner's own "push" in the chat stands in for the owner-mode question, and only for it.
  it('push.chatWord: the owner\'s chat "push" skips the owner question with one line; a forced push, another branch, a newer owner line or off still ask or deny', async () => {
    const p = project({ minTasks: 0, mode: 'owner' });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const ownerRow = (text: string) =>
      JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: `u-${text}`, timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: text } });
    fs.writeFileSync(transcript, `${ownerRow('push')}\n`);
    const withWord = { transcript_path: transcript };
    // A forced push and another branch keep their own deny or ask, with the word in the chat.
    expect((await p.hook('git push --force origin main', withWord))?.permissionDecision).toBe('deny');
    expect(['ask', 'deny']).toContain((await p.hook('git push origin feat/x', withWord))?.permissionDecision);
    // Fix round 3 tests L4: a track with the owner's word in the transcript is still denied, and nothing is recorded.
    const track = await p.hook('git push origin main', { ...withWord, agent_type: 'track' });
    expect(track?.permissionDecision).toBe('deny');
    expect(track?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
    // The plain push of the base: no question, the line as context.
    const h = await p.hook('git push origin main', withWord);
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push" \(.+ UTC\) by default \(push\.chatWord on\)\. .* To change it: .*settings set push\.chatWord off \(every push asks again\)\.$/);
    // PUSH-CHAT-2 (review M2): the line tells the model that the owner's intent is its call.
    expect(h?.additionalContext).toContain('The code only checks that your newest owner line holds the word push; the model judges what you meant');
    expect(JSON.parse(fs.readFileSync(path.join(p.data, 'push-chat-word.json'), 'utf8')).active).toMatchObject({ key: 'uuid:u-push', wordOffset: 0 });
    // No transcript: the owner question as before.
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toMatch(/push\.mode is owner: .*Your chat "push" did not count: no chat transcript/);
    // Fix round 7: a newer owner line without push after it: asked.
    const q = project({ minTasks: 0, mode: 'owner' });
    q.queueMerge('A-1');
    fs.writeFileSync(transcript, `${ownerRow('push')}\n${ownerRow('wait')}\n`);
    expect((await q.hook('git push origin main', withWord))?.permissionDecisionReason).toMatch(/did not count: a newer message of yours came after it/);
    // FAULT-PUSH-1: so is a stop that quotes the loop's command.
    fs.writeFileSync(transcript, `${ownerRow('push')}\n${ownerRow('stop, I saw pulse-check --until 18:00 run')}\n`);
    expect((await q.hook('git push origin main', withWord))?.permissionDecisionReason).toMatch(/did not count: a newer message of yours came after it/);
    // push.chatWord off: every push asks again.
    const off = project({ minTasks: 0, mode: 'owner', chatWord: false });
    off.queueMerge('A-1');
    fs.writeFileSync(transcript, `${ownerRow('push')}\n`);
    expect((await off.hook('git push origin main', withWord))?.permissionDecisionReason).toMatch(/^push-guard: push\.mode is owner: .*\(push\.mode\)\.$/);
  }, 240_000);
  // PUSH-WORD-HOLD-1, the whole hook with dialogs off (what a session sees); its cases are in pushWordHold.test.ts.
  it('a status question after the word: the held line gives the reading, the push with it goes on, and a held secret check takes the owner\'s yes for that commit only', async () => {
    const p = project({ minTasks: 0, mode: 'owner' });
    p.env.CQ_TEST_DIALOG = 'off';
    p.env.QUEUE_SECRET_SCANNER = 'builtin';
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    let rows = 0;
    const row = (content: unknown, extra: object = {}) =>
      fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', uuid: `u-${++rows}`, timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content }, ...extra })}\n`);
    const says = (text: string) => row(text, { origin: { kind: 'human' } });
    const hook = (command: string) => p.hook(command, { transcript_path: transcript });
    says('push');
    says('How is it going?');
    const held = await hook('git push origin main');
    expect(held?.permissionDecision).toBe('deny');
    expect(held?.permissionDecisionReason).toMatch(/# reading: how is it going$/);
    const on = await hook('git push origin main # reading: how is it going');
    expect(on?.permissionDecision).toBeUndefined();
    expect(on?.additionalContext).toContain('I read none of it as a stop: how is it going.');
    // PUSH-WAIT-NEWER-1: a status message, then a stop, both queued over 10 minutes ago; only the status was read.
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const said = (text: string, minutes: number) => ({ type: 'user', origin: { kind: 'human' }, uuid: `q-${text}`, timestamp: ago(minutes), message: { role: 'user', content: text } });
    const queueRow = (operation: string, minutes: number) => ({ type: 'queue-operation', operation, timestamp: ago(minutes) });
    const unread = path.join(p.root, 'unread.jsonl');
    fs.writeFileSync(unread, `${[said('push', 60), queueRow('enqueue', 14), queueRow('enqueue', 12), queueRow('dequeue', 11), said('status', 11)].map((r) => JSON.stringify(r)).join('\n')}\n`);
    const stopWaits = await p.hook('git push origin main # reading: status', { transcript_path: unread });
    expect(stopWaits?.permissionDecision).toBe('deny');
    expect(stopWaits?.permissionDecisionReason).toContain('A message from the owner is on its way into this chat');
    // A finding in the next commit: held by its name, not by the word.
    const key = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
    fs.writeFileSync(path.join(p.dir, 'config.ts'), `export const id = "${key}";\n`);
    p.g(['add', 'config.ts']);
    p.g(['commit', '-q', '-m', 'config']);
    const secret = await hook('git push origin main');
    expect(secret?.permissionDecisionReason).toMatch(/config\.ts:1 \(aws-access-key\)/);
    expect(secret?.permissionDecisionReason).not.toMatch(/waits for the owner's own word/);
    const code = /secret [0-9a-f]{12}/.exec(secret?.permissionDecisionReason ?? '')?.[0];
    // The answer is typed after the hold.
    row([{ type: 'tool_result', tool_use_id: 't', is_error: true, content: `PreToolUse:Bash hook error: ${secret?.permissionDecisionReason}` }], { timestamp: new Date(Date.now() - 90_000).toISOString() });
    says('false alarm');
    const yes = `git push origin main # reading: ${code} / false alarm`;
    const passed = await hook(yes);
    expect(passed?.permissionDecision).toBeUndefined();
    expect(passed?.additionalContext).toContain('goes on by the owner\'s own chat line after that hold: false alarm.');
    p.commit('next.txt', 'chore: one more');
    expect((await hook(yes))?.permissionDecision).toBe('deny');
  }, 240_000);
  it('push.chatWord fix round 1 M2: with another push question still asking, the word is not marked used', async () => {
    const p = project({ minTasks: 0, mode: 'owner' }, { red: true });
    p.queueMerge('A-1');
    p.markHealth();
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBe('ask');
    expect(h?.permissionDecisionReason).toMatch(/BLOCKED/);
    // Fix round 2 tests M1: the chat word did skip the owner question (it is not in the list, not even as "did not
    // count"); BLOCKED is the only question left, and still nothing is recorded.
    expect(h?.permissionDecisionReason).not.toMatch(/did not count/);
    expect(h?.permissionDecisionReason).not.toMatch(/push\.mode is owner/);
    expect(h?.permissionDecisionReason).not.toMatch(/ Also: /);
    expect(h?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'push-chat-word.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
  }, 240_000);
  it('push.chatWord fix round 2 L1 (HOOK-CHATWORD-1): a use whose read hint cannot be saved goes on with one printed line', async () => {
    const p = project({ minTasks: 0, mode: 'owner' });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    // The read hint's place is a folder, so the write of the use fails.
    fs.mkdirSync(path.join(p.data, 'push-chat-word.json'), { recursive: true });
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    // KS-S37 / HOOK-CHATWORD-1: the write is tried twice, then the push goes on (no dialog) and the one
    // CHAT_WORD_UNRECORDED line is printed after the chat word line.
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.permissionDecisionReason ?? '').not.toMatch(/push\.mode is owner/);
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push"/);
    expect(h?.additionalContext).toContain(PB.CHAT_WORD_UNRECORDED);
    expect((h?.additionalContext ?? '').split(PB.CHAT_WORD_UNRECORDED)).toHaveLength(2);
    // KS-S41 (review security L1): the marker alone is written, so the use is recorded and CI green spends the word.
    // OWNER-RECORD-PROTECT-1 r1: plus the store's log row for the word (the folder also holds `ledger`).
    expect(fs.readdirSync(path.join(p.data, 'owner-said-spent')).filter((n) => n.startsWith('push-chat-'))).toHaveLength(1);
    expect(fs.readdirSync(path.join(p.data, 'owner-said-spent'))).toContain('ledger');
  }, 240_000);
  // PUSH-FRICTION-1 fix round 1 (tests M2): the real batch question (no stub), with a batch under push.minTasks.
  it('PUSH-FRICTION-1 (P0-1): a chat push in owner mode under push.minTasks asks no count question; threshold mode asks about the count', async () => {
    const p = project({ minTasks: 10, mode: 'owner' });
    p.queueMerge('A-1');
    p.queueMerge('A-2');
    p.queueMerge('A-3');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBeUndefined();
    expect(h?.permissionDecisionReason ?? '').not.toMatch(/merged tasks/);
    expect(h?.additionalContext).toMatch(/^I pushed on your chat word "push"/);
    // Without the word the owner question asks alone, with no count question beside it (PUSH-HOLDS-CUT-2).
    const alone = (await p.hook('git push origin main'))?.permissionDecisionReason;
    expect(alone).toMatch(/^push-guard: push\.mode is owner/);
    expect(alone).not.toMatch(/of 10 merged tasks/);
    // The same batch in threshold mode: the count asks.
    const q = project({ minTasks: 10 });
    q.queueMerge('A-1');
    q.queueMerge('A-2');
    q.queueMerge('A-3');
    expect((await q.hook('git push origin main'))?.permissionDecisionReason).toMatch(/^push-guard: 3 of 10 merged tasks since the last push/);
  }, 240_000);
  // PUSH-FRICTION-1 fix round 1 (tests M1): the hook's own wiring (foldedDenies into decideShell), not a ctx stub. The
  // owner's line with "push" says more than push and has no answer yet, so the owner-first check refuses the push; the word
  // stays unused for the retry. (A line that is the push order alone refuses nothing: claudeOwnerPending.test.ts.)
  it('PUSH-FRICTION-1 (P0-2): a chat push the owner-first check refuses does not spend the word; the answered retry uses it', async () => {
    const p = project({ minTasks: 0, mode: 'owner' });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'say what goes out, then push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    const bash = { transcript_path: transcript, tool_name: 'Bash' };
    const refused = await p.hook('git push origin main', bash);
    expect(refused?.permissionDecision).toBe('deny');
    expect(refused?.permissionDecisionReason).toMatch(/OWNER FIRST/);
    expect(refused?.additionalContext ?? '').not.toMatch(/chat word/);
    expect(fs.existsSync(path.join(p.data, 'push-chat-word.json'))).toBe(false);
    expect(fs.existsSync(path.join(p.data, 'owner-said-spent'))).toBe(false);
    // The owner is answered: the retry goes on the same word, and only now is it recorded as used.
    const answer = { type: 'assistant', timestamp: new Date(Date.now() - 4 * 60_000).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Pushing main now.' }] } };
    fs.appendFileSync(transcript, `${JSON.stringify(answer)}\n`);
    const ok = await p.hook('git push origin main', bash);
    expect(ok?.permissionDecision).toBeUndefined();
    expect(ok?.additionalContext).toMatch(/I pushed on your chat word "say what goes out, then push"/);
    expect(JSON.parse(fs.readFileSync(path.join(p.data, 'push-chat-word.json'), 'utf8')).active).toMatchObject({ key: 'uuid:u-push' });
  }, 240_000);
  it('push.chatWord fix round 6 (tests M1): a green ciWatch row in the time log on the pushed tip spends the word; the next push asks', async () => {
    const p = project({ minTasks: 0, mode: 'owner' });
    p.queueMerge('A-1');
    const transcript = path.join(p.root, 'session.jsonl');
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(transcript, `${JSON.stringify(row)}\n`);
    expect((await p.hook('git push origin main', { transcript_path: transcript }))?.permissionDecision).toBeUndefined();
    // PUSH-FRICTION-1 (P0-2): a green counts only at or after the word's first push.
    fs.writeFileSync(p.env.QUEUE_TIME_LOG, `${JSON.stringify({ event: 'ciWatch', sha: p.g(['rev-parse', 'main']), verdict: 'green', time: new Date(Date.now() + 1000).toISOString() })}\n`);
    const h = await p.hook('git push origin main', { transcript_path: transcript });
    expect(h?.permissionDecision).toBe('ask');
    expect(h?.permissionDecisionReason).toMatch(/Your chat "push" did not count: your "push" is spent: CI is green/);
  }, 240_000);
  it('asks on a red base at the tip even above the threshold and with minTasks 0', async () => {
    const p = project({ minTasks: 0 }, { red: true });
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
    p.markHealth();
    const h = (await p.hook('git push origin main'));
    const at = p.g(['rev-parse', 'main']).slice(0, 7);
    expect(h.permissionDecision).toBe('ask');
    // PCV: push-check's verdict for the tip is BLOCKED, and its reason holds the red base (no second question).
    expect(h.permissionDecisionReason).toBe(
      `push-guard: push-check says BLOCKED for main at ${at}: base is red at ${at}. Run \`ravenseat push-check\` to see it; a push stays the owner's word. Say yes only if you mean to push past it (push.mode).`,
    );
    // PUSH-HOLDS-CUT-2: an old config that turned the retired questions off changes nothing, in owner mode too.
    for (const mode of ['owner', 'threshold']) {
      const old = project({ mode, minTasks: 0, ownerAsk: false, fullGateAsk: false, verdictAsk: false }, { red: true });
      old.queueMerge('A-1');
      old.markHealth();
      const held = await old.hook('git push origin main');
      expect(held?.permissionDecision, mode).toBe('ask');
      expect(held?.permissionDecisionReason, mode).toContain(`push-check says BLOCKED for main at ${old.g(['rev-parse', 'main']).slice(0, 7)}: base is red at`);
    }
  }, 240_000);
  it('a required pre-push run: asks when the tip has no green full gate from ravenseat; a forged time log row or another sha does not count', async () => {
    const FULL = 'node -e "process.exit(0)"';
    // PUSH-HOLDS-CUT-2: without push.prepush a full gate that never ran asks nothing.
    const free = project({ minTasks: 1 }, { extra: { gates: { full: [FULL] } } });
    free.queueMerge('A-1');
    expect(await free.hook('git push origin main')).toBeNull();
    const p = project({ minTasks: 1, prepush: 'npm t' },{ extra: { gates: { full: [FULL] } } });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const ask = async () => (await p.hook('git push origin main'));
    // The forgeries: a green full row in the time log for the tip, and a green evidence entry for another commit.
    fs.writeFileSync(
      path.join(p.data, 'times.jsonl'),
      JSON.stringify({ time: 't', event: 'gate', kind: 'full', sha: tip, ok: true, exit: 0, clean: true, gates: [FULL] }) + '\n',
    );
    fs.writeFileSync(
      path.join(p.data, 'gate-evidence.json'),
      JSON.stringify({ version: 1, entries: [{ sha: p.g(['rev-parse', 'main~1']), kind: 'full', ok: true, exit: 0, clean: true, gates: [FULL] }] }),
    );
    const h = (await ask());
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toBe(
      `push-guard: push-check says BLOCKED for main at ${tip.slice(0, 7)}: no green full gate recorded on ${tip.slice(0, 7)} (run ravenseat gates --full in the main checkout, on the tip, with no uncommitted changes). Run \`ravenseat push-check\` to see it; a push stays the owner's word. Say yes only if you mean to push past it (push.mode).`,
    );
    // The orchestrator's own full gate in the main checkout records the evidence: no question any more.
    expect((await p.gates(['--full'])).status).toBe(0);
    expect((await ask())).toBeNull();
    // A new commit moves the tip: asked again.
    p.queueMerge('A-2');
    expect((await ask())?.permissionDecision).toBe('ask');
  }, 240_000);
  // e2e-ok: only the hook joins the setting, the real gate records and the questions (PUSH-HOLDS-CUT-1)
  it('per-merge: a hand push with no full gate recorded goes on; a red gate, delta run or base, a broken gate record, a secret or a force still stops', async () => {
    const p = project({ mode: 'per-merge' }, { extra: { gates: { full: ['node -e "process.exit(1)"'] } } });
    p.env.QUEUE_SECRET_SCANNER = 'builtin';
    p.queueMerge('A-1');
    expect(await p.hook('git push origin main')).toBeNull();
    for (const c of ['git push --force origin main', 'git push origin --delete main', 'git push --mirror origin'])
      expect((await p.hook(c))?.permissionDecision, c).toBe('deny');
    const store = path.join(p.data, 'gate-evidence.json');
    fs.writeFileSync(store, '{ broken');
    const unread = await p.hook('git push origin main');
    expect(unread?.permissionDecision).toBe('ask');
    expect(unread?.permissionDecisionReason).toContain('gate-evidence.json could not be read');
    // A red delta run on the tip proves nothing, so the full gate is only "missing"; it is red all the same.
    const tip = p.g(['rev-parse', 'main']);
    fs.writeFileSync(store, JSON.stringify({ version: 1, entries: [{ sha: tip, kind: 'delta', writer: 'orchestrator', ok: false, exit: 1, clean: true, gates: [] }] }));
    const delta = await p.hook('git push origin main');
    expect(delta?.permissionDecision).toBe('ask');
    expect(delta?.permissionDecisionReason).toContain(`the delta run on ${tip.slice(0, 7)} is red`);
    fs.rmSync(store);
    // The base's newest check is red, at an older tip.
    const health = path.join(p.data, 'base-health.json');
    fs.writeFileSync(health, JSON.stringify({ current: { tip: 'd'.repeat(40), status: 'red' }, history: [] }));
    const base = await p.hook('git push origin main');
    expect(base?.permissionDecision).toBe('ask');
    expect(base?.permissionDecisionReason).toContain('the newest base check was red, at ddddddd');
    fs.rmSync(health);
    expect((await p.gates(['--full'])).status).not.toBe(0);
    const red = await p.hook('git push origin main');
    expect(red?.permissionDecision).toBe('ask');
    expect(red?.permissionDecisionReason).toContain('the full gate is red');
    // PUSH-RED-1: the next commit has no gate run of its own, and nothing has shown the red one before it fixed. The
    // other cases are in gateEvidence.test.ts and autoPushRun.test.ts.
    fs.writeFileSync(path.join(p.dir, 'j.txt'), 'j\n');
    p.g(['add', '--', 'j.txt']);
    p.g(['commit', '-q', '-m', 'add j.txt', '-m', 'Queue: orchestrator']);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toContain(`the full gate run at ${tip.slice(0, 7)}, 1 commit(s) before the tip, is red`);
    // No full gate set up: a red quick run on the tip still asks.
    const config = fs.readFileSync(p.env.QUEUE_CONFIG, 'utf8');
    const next = p.g(['rev-parse', 'main']);
    fs.writeFileSync(p.env.QUEUE_CONFIG, JSON.stringify({ ...JSON.parse(config), gates: {} }));
    fs.writeFileSync(store, JSON.stringify({ version: 1, entries: [{ sha: next, kind: 'quick', writer: 'orchestrator', ok: false, exit: 1, clean: true, gates: [] }] }));
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toContain(`the quick gate run on ${next.slice(0, 7)} is red (cleared by`);
    // PUSH-HOLDS-CUT-2: with a quick gate to clear it, it still asks with a commit on top.
    fs.writeFileSync(p.env.QUEUE_CONFIG, JSON.stringify({ ...JSON.parse(config), gates: { quick: ['node -v'] } }));
    fs.writeFileSync(path.join(p.dir, 'm.txt'), 'm\n');
    p.g(['add', '--', 'm.txt']);
    p.g(['commit', '-q', '-m', 'add m.txt', '-m', 'Queue: orchestrator']);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toContain(`the quick gate run at ${next.slice(0, 7)}, 1 commit(s) before the tip, is red`);
    fs.writeFileSync(p.env.QUEUE_CONFIG, config);
    fs.rmSync(store);
    // A key in the next commit: held by the secret scan alone.
    fs.writeFileSync(path.join(p.dir, 'k.txt'), `${['AKIA', 'QWERTYUIOPASDFGH'].join('')}\n`);
    p.g(['add', '--', 'k.txt']);
    p.g(['commit', '-q', '-m', 'add k.txt', '-m', 'Queue: orchestrator']);
    const secret = await p.hook('git push origin main');
    expect(secret?.permissionDecision).toBe('ask');
    expect(secret?.permissionDecisionReason).toContain('k.txt:1');
    expect(secret?.permissionDecisionReason).not.toContain('full gate');
    // PL-FINDING-480: an own commit holds only until a merge on top of it passed its gate, with push-check's words.
    const own = project({ mode: 'per-merge' });
    const byHand = own.commit('own.txt', 'fix by hand', '');
    const merged = own.queueMerge('A-1');
    const held = (await own.hook('git push origin main'))?.permissionDecisionReason;
    expect(held).toContain('1 commit not from the queue');
    const waits = await own.pushCheck();
    expect(waits.out).toMatch(/BLOCKED \(Your commit waits for .*: [0-9a-f]{8} fix by hand/);
    // FLOW-OWNWORK-1: the developer's commit by name, with the verdict and the exit code as before.
    expect(waits.code).toBe(2);
    expect(waits.out).toContain(`Your commit waits before it is pushed: ${byHand.slice(0, 8)} fix by hand`);
    fs.writeFileSync(path.join(own.data, 'base-health.json'), JSON.stringify({ current: { tip: merged, status: 'green' }, history: [] }));
    expect(await own.hook('git push origin main')).toBeNull();
    const goes = await own.pushCheck();
    expect(goes.out).toContain('Verdict: READY');
    expect(goes.out).toContain(`Your commit goes along with this push: ${byHand.slice(0, 8)} fix by hand`);
  }, 240_000);
  it('denies a queue agent a command that could forge gate evidence; the orchestrator and plain gate runs are free', async () => {
    const p = project({ minTasks: 1 });
    const decision = async (command: string, agent_type?: string) =>
      (await p.hook(command, agent_type ? { agent_type } : {}))?.permissionDecision ?? null;
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --evidence', 'track')).toBe('deny');
    expect(await decision('node "C:/x/ravenseat.mjs" gates --full --cwd ../main', 'track')).toBe('deny');
    expect(await decision('echo {} > scripts/.queue/gate-evidence.json', 'track-d')).toBe('deny');
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --log x', 'track')).toBeNull();
    expect(await decision('git commit -m "gates: add --cwd note"', 'track')).toBeNull();
    // The orchestrator (no agent_type) may run the gates with --evidence.
    expect(await decision('node scripts/orchestrator/gates.mjs --quick --evidence')).toBeNull();
  }, 240_000);
  it('PCV: asks when push-check says BLOCKED (the remote is ahead); an agent that reaches the push is denied', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.commit('x.txt', 'chore: x');
    p.g(['push', '-q', 'origin', 'main']);
    p.g(['reset', '-q', '--hard', 'HEAD~1']);
    p.queueMerge('A-1');
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (origin/main has 1 commit(s) not in main)');
    const h = (await p.hook('git push origin main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect(h.permissionDecisionReason).toContain('origin/main has 1 commit(s) not in main');
    // dontAsk: no one sees the question, so it is a deny with the way out.
    expect((await p.hook('git push origin main', { permission_mode: 'dontAsk' }))?.permissionDecision).toBe('deny');
    expect((await p.hook('git push origin main', { agent_type: 'general-purpose', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    // Merged in: READY, no question.
    p.g(['merge', '-q', '-m', 'merge origin/main', '-m', 'Queue: orchestrator', 'origin/main']);
    expect((await p.hook('git push origin main'))).toBeNull();
  }, 240_000);
  it('pcv fix round 1: another source, a ref moved earlier in the line, or an agent without the tracking ref get no verdict', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
    // M1: the verdict is for main; a push that sends another commit to main has none.
    p.g(['checkout', '-q', '-b', 'feat']);
    p.commit('z.txt', 'chore: z');
    for (const c of ['git push origin feat:main', 'git push origin HEAD:main', 'git push origin refs/heads/feat:refs/heads/main']) {
      const h = (await p.hook(c));
      expect(h?.permissionDecision, c).toBe('ask');
      expect(h.permissionDecisionReason, c).toContain('push-check has no verdict for main');
    }
    expect((await p.hook('git push origin feat:main', { agent_type: 'general-purpose', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    expect((await p.hook('git push origin main'))).toBeNull();
    p.g(['checkout', '-q', 'main']);
    // M2: a commit (or any ref move) earlier in the same line ships a tip push-check never read.
    const m = (await p.hook('git commit --allow-empty -m x && git push origin main'));
    expect(m?.permissionDecision).toBe('ask');
    expect(m.permissionDecisionReason).toContain('`git commit` earlier in the same line');
    expect((await p.hook('git status && git push origin main'))).toBeNull();
    // M3: the first-push skip is the main session's; an agent that removed the tracking ref is denied.
    p.g(['update-ref', '-d', 'refs/remotes/origin/main']);
    expect((await p.hook('git push origin main'))).toBeNull();
    const a = (await p.hook('git push origin main', { agent_type: 'general-purpose', agent_id: 'a1' }));
    expect(a?.permissionDecision).toBe('deny');
    expect(a.permissionDecisionReason).toContain('no origin/main tracking ref');
  }, 240_000);
  it('pcv fix round 2: a source is the base by name only; an agent pushes the base alone or after reads', async () => {
    const p = project({ minTasks: 0 }, { extra: { agentGuard: { enabled: true, queueRules: false } } });
    p.queueMerge('A-1');
    const green = p.g(['rev-parse', 'main']).trim();
    // refs/x on main's tip, branch x on a commit push-check never read: git push sends refs/heads/x.
    p.g(['checkout', '-q', '-b', 'x']);
    p.commit('w.txt', 'chore: w');
    p.g(['checkout', '-q', 'main']);
    p.g(['update-ref', 'refs/x', green]);
    const h = (await p.hook('git push origin x:main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('the push sends x');
    expect((await p.hook('git push origin HEAD:main'))).toBeNull();
    expect((await p.hook('git push origin refs/heads/main'))).toBeNull();
    const agent = { agent_type: 'general-purpose', agent_id: 'a1' };
    expect((await p.hook('git push origin main', agent))).toBeNull();
    expect((await p.hook('git status && git push origin main', agent))).toBeNull();
    const r = (await p.hook('npm run release && git push origin main', agent));
    expect(r?.permissionDecision).toBe('deny');
    expect(r.permissionDecisionReason).toContain('`npm` runs earlier in the same line');
    // The main session keeps the ref rule only: a script before the push is the owner's call.
    expect((await p.hook('npm run release && git push origin main'))).toBeNull();
  }, 240_000);
  it('FR-19: a tag on a commit the remote base has asks; on an unpushed commit, or as a branch name too, it is denied', async () => {
    // Q-U2: push.otherBranches "deny" pins the branch deny (the default "ask" would ask for those two as branch pushes).
    const p = project({ minTasks: 0, tagAsk: true, otherBranches: 'deny' });
    p.g(['tag', 'v1']);
    const h = (await p.hook('git push origin v1'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('tag v1');
    expect((await p.hook('git push origin v1', { agent_type: 'track', agent_id: 'a1' }))?.permissionDecision).toBe('deny');
    p.commit('y.txt', 'chore: y');
    p.g(['tag', 'v2']);
    expect((await p.hook('git push origin v2'))?.permissionDecision).toBe('deny');
    p.g(['branch', 'v1']);
    expect((await p.hook('git push origin v1'))?.permissionDecision).toBe('deny');
  }, 240_000);
  // PUSH-WORD-ONLY-1: the main session's CI proof push to a batch/ branch is a push: without the owner's "push" one deny
  // line (never a dialog); with the word it goes on and the use is recorded as the chat word's.
  it('PUSH-WORD-ONLY-1: a batch/ proof push without the owner\'s word is one deny line; with the word it goes on', async () => {
    const p = project({ mode: 'owner', minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'] });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const proof = `git push origin ${tip}:refs/heads/batch/x`;
    const refused = await p.hook(proof);
    expect(refused?.permissionDecision).toBe('deny');
    expect(refused?.permissionDecisionReason).toMatch(/^push-guard: a push to a batch\/ branch is a push, and only the owner's "push" starts one \(no chat transcript to read\)\. Nothing was pushed\./);
    expect(refused?.permissionDecisionReason).not.toMatch(/\n/);
    // A newer owner line after the word: still refused.
    ownerWord(p);
    const transcript = path.join(p.root, 'transcripts', 'session.jsonl');
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: 'u-later', timestamp: new Date().toISOString(), message: { role: 'user', content: 'As recommend' } })}\n`);
    expect((await p.hook(proof, { transcript_path: transcript }))?.permissionDecisionReason).toMatch(/a newer message of yours came after it/);
    // The owner's "push" as the newest line: no deny, no question; the chat word line goes along.
    fs.writeFileSync(transcript, '');
    ownerWord(p);
    const ok = await p.hook(proof, { transcript_path: transcript });
    expect(ok?.permissionDecision ?? 'allow').toBe('allow');
    expect(ok?.additionalContext ?? '').toContain('I pushed on your chat word "push"');
    // A track never gets there: its push is denied as before, with or without the word.
    expect((await p.hook(proof, { transcript_path: transcript, agent_type: 'track' }))?.permissionDecision).toBe('deny');
  }, 240_000);
  it('PUSH-WORD-ONLY-1: CI proof off, a push of main and batch/ together, and a batch/ the owner allows (push.allowBranches)', async () => {
    // The CI proof off: no proof branches, so the batch/ push is another branch's question, as before.
    const off = project({ minTasks: 0 });
    off.queueMerge('A-1');
    const offTip = off.g(['rev-parse', 'main']);
    const plain = await off.hook(`git push origin ${offTip}:refs/heads/batch/x`);
    expect(plain?.permissionDecision).toBe('ask');
    expect(plain?.permissionDecisionReason).not.toMatch(/only the owner's "push" starts one/);
    // main and batch/ in one line without the word: the batch/ part denies the whole line.
    const p = project({ mode: 'owner', minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'] });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    const mixed = await p.hook(`git push origin main ${tip}:refs/heads/batch/x`);
    expect(mixed?.permissionDecision).toBe('deny');
    expect(mixed?.permissionDecisionReason).toMatch(/only the owner's "push" starts one/);
    // push.allowBranches covers batch/*: the owner's own allowance, so no word check on it.
    const allowed = project({ mode: 'owner', minTasks: 0, ciProof: true, ciProofWorkflows: ['CI'], allowBranches: ['batch/*'] });
    allowed.queueMerge('A-1');
    const allowedTip = allowed.g(['rev-parse', 'main']);
    expect((await allowed.hook(`git push origin ${allowedTip}:refs/heads/batch/x`))?.permissionDecisionReason ?? '').not.toMatch(/only the owner's "push" starts one/);
  }, 240_000);
  it('nothing to push, or no remote ref: no question (fails open)', async () => {
    const p = project({ minTasks: 5 });
    expect((await p.hook('git push origin main'))).toBeNull();
    p.g(['update-ref', '-d', 'refs/remotes/origin/main']);
    p.queueMerge('A-1');
    expect((await p.hook('git push origin main'))).toBeNull();
  }, 240_000);
});

// PUSH-HOLD-FLOW-1 r2 (review M1): push-check as a process prints the secret scan line right after the verdict, with the
// finding's file, line and rule and never its value, and the JSON key secret_scan. The rules: pushChatWord.test.ts.
describe('push-check: the secret scan line', { concurrent: true, timeout: 240_000 }, () => {
  const scanned = () => {
    const p = project({ minTasks: 0 });
    (p.env as Record<string, string | undefined>).QUEUE_SECRET_SCANNER = 'builtin';
    return p;
  };
  const lineAfterVerdict = (out: string) => {
    const lines = out.split(/\r?\n/);
    const at = lines.findIndex((l) => l.startsWith('Verdict: '));
    return at >= 0 ? lines[at + 1] : `no Verdict line in: ${out}`;
  };
  // e2e-ok: acceptance 1 is the line push-check prints after its verdict; only the real process run on a real git range shows it (one repo, both cases)
  it('nothing found, then a finding: the line after the verdict names file, line, rule and the range scanned, never the value; JSON has secret_scan', async () => {
    const p = scanned();
    p.commit('b.txt', 'feat: b');
    expect(lineAfterVerdict((await p.pushCheck()).out)).toMatch(/^Secret scan: nothing found in what a push of this tip sends \(origin\/main\.\.[0-9a-f]{8}; /);
    // Built at run time, so this file holds no key the scanners know.
    const value = ['AKIA', 'IOSFODNN7', 'FAKEKEY'].join('');
    fs.writeFileSync(path.join(p.dir, 'k.txt'), `one\nkey ${value}\n`);
    p.g(['add', '--', 'k.txt']);
    p.g(['commit', '-q', '-m', 'add k.txt']);
    const tip = p.g(['rev-parse', 'HEAD']);
    const text = await p.pushCheck();
    const line = lineAfterVerdict(text.out);
    expect(line).toMatch(/^Secret scan: the push guard will hold a push of this tip \(origin\/main\.\.[0-9a-f]{8}; a batch\/ push is scanned on its own range at the push\) on 1 possible secret\(s\) \(built-in scan\): k\.txt:2 \(aws-access-key\) in [0-9a-f]{7}\./);
    expect(line).toMatch(/\(secret [0-9a-f]{12}\)\.$/);
    expect(text.out).not.toContain(value);
    const json = JSON.parse((await p.pushCheck('--json')).out);
    expect(json.secret_scan).toMatchObject({ scanner: 'built-in', incomplete: null, hits: [{ file: 'k.txt', line: 2, rule: 'aws-access-key', commit: tip.slice(0, 7) }] });
    expect(json.secret_scan.code).toMatch(/^secret [0-9a-f]{12}$/);
    expect(JSON.stringify(json)).not.toContain(value);
  }, 240_000);
});

describe('push-check batch status', { concurrent: true, timeout: 240_000 }, () => {
  it('NOT YET and READY lines, and the batch in --json', async () => {
    // LARGE is at 50 merged tasks (fixed since SETTINGS-CUT-B); the unit test above covers it.
    const p = project({ mode: 'threshold', minTasks: 2 });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.code).toBe(0);
    expect(c.out).toMatch(/Batch: 1 merged task\(s\) \/ 3 commit\(s\) unpushed, oldest .* old; base not checked at this tip/);
    expect(c.out).toContain('Verdict: NOT YET (1 of 2 merged tasks).');
    expect(c.out).toContain('Push mode threshold: push when the verdict below is READY or LARGE, never BLOCKED.');
    p.queueMerge('A-2');
    expect((await p.pushCheck()).out).toContain('Verdict: READY (2 of 2 merged tasks).');
    const j = JSON.parse((await p.pushCheck('--json')).out);
    expect(j.batch).toMatchObject({ mode: 'threshold', task_count: 2, tasks: ['A-1', 'A-2'], verdict: 'READY', base_health: 'unknown' });
  }, 240_000);
  // FEEDBACK #68: BLOCKED only by a missing full gate names the one command that runs it (and pushes nothing); NOT YET
  // only by the batch size says the owner's word overrides it. Always on since SETTINGS-CUT-B (push.nextStep is retired).
  it('#68: the Next line after BLOCKED (missing full gate) and NOT YET (batch size), and in --json', async () => {
    const p = project({ mode: 'threshold', minTasks: 2, prepush: 'npm t' }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).toContain('Next: ravenseat gates --full in the main checkout (runs the full gate on the tip, pushes nothing), then ravenseat push-check again.');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.next_step).toContain('ravenseat gates --full');
    // PUSH-DOCS-1: in push mode owner the missing proof holds nothing, so the same tip is only below the batch size.
    const cfg = JSON.parse(fs.readFileSync(p.env.QUEUE_CONFIG, 'utf8'));
    fs.writeFileSync(p.env.QUEUE_CONFIG, JSON.stringify({ ...cfg, push: { ...cfg.push, mode: 'owner' } }));
    c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: NOT YET (1 of 2 merged tasks).');
    // PUSH-WORD-ONLY-1: no owner word in the chat, so no push step.
    expect(c.out).not.toMatch(/push now|git push/);
    ownerWord(p);
    expect((await p.pushCheck()).out).toContain(
      'Next: the batch size is only information in push mode owner. When the owner has said "push", their word overrides minTasks (1 of 2): push now.',
    );
  }, 240_000);
  it('a required pre-push run: BLOCKED without a green full gate from ravenseat on the tip, READY after ravenseat gates --full in the main checkout', async () => {
    const p = project({ mode: 'threshold', minTasks: 1, prepush: 'npm t' }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    let c = (await p.pushCheck());
    expect(c.out).toContain('full gate not run on this tip');
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // The track's own run in a linked worktree (where agent worktrees live) is not evidence.
    const wt = path.join(p.dir, '.claude', 'worktrees', 'wt');
    p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
    expect((await p.gates(['--full'], wt)).status).toBe(0);
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect((await p.gates(['--full'])).status).toBe(0);
    c = (await p.pushCheck());
    expect(c.out).toContain('full gate GREEN');
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.full_gate).toBe('green');
  }, 240_000);
  it('PUSH-PROOF-CMD-1: with the CI proof on and no proof, one ready push command to the next free batch/ name on the remote; push-check never pushes, and --push is refused', async () => {
    const p = project({ mode: 'threshold', minTasks: 1, ciProof: true, ciProofWorkflows: ['CI'], prepush: 'npm t' }, { extra: { gates: { full: ['node -e "process.exit(0)"'] } } });
    p.queueMerge('A-1');
    const tip = p.g(['rev-parse', 'main']);
    // gh stand-in: no CI runs at all, so the tip has no proof (never the real gh).
    const gh = path.join(p.root, 'gh-none.mjs');
    fs.writeFileSync(gh, "export default () => ({ code: 0, out: '[]' });\n");
    p.env.QUEUE_CI_GH = gh;
    // Batch branches already on the (local, bare) remote today: 1 and 3, so the next free one is 4.
    const day = new Date().toISOString().slice(0, 10);
    const bare = path.join(p.root, 'remote.git');
    for (const n of [1, 3]) p.g(['branch', `batch/${day}-${n}`, 'main'], {}, bare);
    const heads = () => p.g(['for-each-ref', '--format=%(refname)', 'refs/heads/'], {}, bare);
    const before = heads();
    const config = fs.readFileSync(p.env.QUEUE_CONFIG, 'utf8');
    // PUSH-DOCS-1: in push mode owner the missing proof holds nothing, so there is no proof step, with or without the word.
    // (The free name before the word, for a red full run: queueHandover.test.ts FR-195.)
    fs.writeFileSync(p.env.QUEUE_CONFIG, JSON.stringify({ ...JSON.parse(config), push: { ...JSON.parse(config).push, mode: 'owner' } }));
    const quiet = await p.pushCheck();
    expect(quiet.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(quiet.out).not.toMatch(/git push|Next: push|CI proof branch/);
    expect(JSON.parse((await p.pushCheck('--json')).out).batch.proof_push).toBeUndefined();
    // PUSH-HOLDS-CUT-2: with no pre-push run set up the missing full gate blocks nothing, so a push blocked by the base
    // gets no line about a proof.
    const { prepush: _prepush, ...push } = JSON.parse(config).push;
    fs.writeFileSync(p.env.QUEUE_CONFIG, JSON.stringify({ ...JSON.parse(config), push }));
    const health = path.join(p.data, 'base-health.json');
    fs.writeFileSync(health, JSON.stringify({ current: { tip, status: 'red' }, history: [] }));
    const base = await p.pushCheck();
    expect(base.out).toContain('Verdict: BLOCKED (base is red at');
    expect(base.out).not.toContain('CI proof branch');
    fs.rmSync(health);
    fs.writeFileSync(p.env.QUEUE_CONFIG, config);
    ownerWord(p);
    const c = await p.pushCheck();
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    const pushes = c.out.match(/git push \S+ \S+:refs\/heads\/[^\s;]+/g) ?? [];
    expect(pushes).toEqual([`git push origin ${tip}:refs/heads/batch/${day}-4`]);
    expect(c.out).toContain(`ravenseat push-check --watch-ci ${tip} (run_in_background)`);
    const j = JSON.parse((await p.pushCheck('--json')).out);
    expect(j.batch.proof_push).toEqual({ branch: `batch/${day}-4`, free: true, command: pushes[0], watch: `ravenseat push-check --watch-ci ${tip}` });
    // Read only: the remote has the same branches after both runs, the new name included nowhere.
    expect(heads()).toBe(before);
    // Asked to push, push-check refuses and still pushes nothing.
    // Fix round 1 M1: each flag that asks for a push (and a --push=value) is refused the same way.
    for (const flag of ['--push', '--run', '--execute', '--yes', '--go', '--push=1']) {
      const asked = await p.pushCheck(flag);
      expect(asked.code, flag).toBe(1);
      expect(asked.out, flag).toContain('push-check: refused: push-check never pushes');
    }
    expect(heads()).toBe(before);
  }, 240_000);
  it('DP-5: a green CI run on exactly the tip is the full proof for push-check and the push guard; pending, another sha or off is not', async () => {
    const { p, tip, runs, calls, callList, agent } = ciProject();
    // PUSH-WORD-ONLY-1: the owner said "push", so push-check prints the proof push command below.
    ownerWord(p);

    // Pending: no proof, today's verdict, with one line saying why; the guard asks the main session and denies an agent.
    runs({ status: 'in_progress', conclusion: '' });
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // PUSH-PROOF-CMD-1 acceptance 4: the remote's heads could not be read (QUEUE_REMOTE_HEADS absent): the placeholder.
    expect(c.out).toContain(`git push origin ${tip}:refs/heads/batch/${new Date().toISOString().slice(0, 10)}-<n>;`);
    expect(c.out).toContain('the remote could not be read, so pick a free <n> first');
    expect(c.out).toContain(`CI proof: not counted (CI on ${tip.slice(0, 12)} is not done (in_progress)). It only counts runs that already finished on exactly ${tip.slice(0, 8)}`);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    // A green run, but for another commit: no proof either.
    runs({ headSha: p.g(['rev-parse', 'main~1']) });
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');

    // Green on exactly the tip: READY by the CI proof, and the guard reads the same verdict through pushProof.
    runs();
    c = (await p.pushCheck());
    expect(c.out).toContain(`full gate by CI proof: CI GREEN at ${tip.slice(0, 7)} (CI), a run that already finished on exactly this commit`);
    expect(c.out).toContain('push-check never waits for CI');
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch).toMatchObject({ full_gate: 'green', full_gate_proof: 'ci', ci_runs: [{ name: 'CI', id: 5 }] });
    expect((await p.hook('git push origin main'))).toBeNull();
    expect((await p.hook('git push origin main', agent))).toBeNull();
    // Fix round 1 L1: every call names the push remote's repo.
    expect(callList().every((a: string[]) => a.slice(-2).join(' ') === '--repo github.com/acme/app')).toBe(true);

    // Off (the default): gh is never asked, and the tip needs the local full gate again.
    const cfgFile = String(p.env.QUEUE_CONFIG);
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, push: { ...cfg.push, ciProof: false } }));
    const before = calls();
    c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).not.toContain('CI proof');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    expect(calls()).toBe(before);
  }, 240_000);
  // e2e-ok: acceptance 1 is what push-check prints and what the hook lets through on one real git range
  it('PUSH-DOCS-1: green CI on the remote tip and one README commit on top: READY with the proven commit named, no batch/ step, and the push goes on the word', async () => {
    const { p, tip, runs, calls } = ciProject({ mode: 'owner' });
    p.g(['update-ref', 'refs/remotes/origin/main', tip]);
    runs();
    p.commit('README.md', 'docs: the readme', '');
    ownerWord(p);
    const c = await p.pushCheck();
    const at = tip.slice(0, 7);
    expect(c.out).toContain(`full gate by CI proof: CI GREEN at ${at} (CI), only docs changed since (no new run needed)`);
    expect(c.out).toContain(`Verdict: READY (only docs changed since ${at}, which CI proved).`);
    expect(c.out).not.toMatch(/refs\/heads\/batch|CI proof branch|^CI proof:|gates --full|^Next:/m);
    // One question to GitHub for the tip, one for the commit on the remote.
    expect(calls()).toBe(2);
    expect(JSON.parse((await p.pushCheck('--json')).out).batch).toMatchObject({ verdict: 'READY', full_gate: 'green', full_gate_proof: 'ci', docs_since: tip });
    const h = await p.hook('git push origin main', { transcript_path: path.join(String(p.env.QUEUE_TRANSCRIPTS), 'session.jsonl') });
    expect(h?.permissionDecision, JSON.stringify(h)).toBeUndefined();
    expect(h?.additionalContext).toMatch(/I pushed on your chat word "push"/);
    expect(h?.additionalContext).not.toContain('No green full gate or CI run is recorded');
  }, 240_000);
  /**
   * dp1 r2 #3: a stand-in quick gate that reads the test files under src/__tests__ (fixtures aside) and prints vitest's
   * per-file lines: FAIL for a file that still holds "stale", a check mark otherwise, then the summary (3 tests in all).
   */
  const RUN_TESTS = [
    "import fs from 'node:fs';",
    "const dir = 'src/__tests__';",
    "const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.test.ts')).map((f) => `${dir}/${f}`) : [];",
    "const bad = files.filter((f) => fs.readFileSync(f, 'utf8').includes('stale'));",
    "for (const f of files) console.log(bad.includes(f) ? ` \\u276f ${f} (1 test | 1 failed) 1ms\\n FAIL  ${f} > x` : ` \\u2713 ${f} (1 test) 1ms`);",
    "if (bad.length) { console.log(` Test Files  ${bad.length} failed | ${files.length - bad.length} passed (${files.length})`); process.exit(1); }",
    "console.log(` Test Files  ${files.length} passed (${files.length})`);",
    "console.log('      Tests  3 passed (3)');",
  ].join('\n') + '\n';
  /** A project whose quick gate is RUN_TESTS (or QUICK) and whose full gate is green; A = the full-green tip. */
  async function deltaProject(quick = 'node run-tests.mjs') {
    const p = project({ minTasks: 1, prepush: 'npm t' }, { extra: { gates: { quick: [quick], full: ['node -e "process.exit(0)"'] } } });
    fs.writeFileSync(path.join(p.dir, 'run-tests.mjs'), RUN_TESTS);
    p.g(['add', '--', 'run-tests.mjs']);
    p.g(['commit', '-q', '-m', 'the test runner', '-m', 'Queue: orchestrator']);
    p.queueMerge('A-1');
    expect((await p.gates(['--full'])).status).toBe(0);
    fs.mkdirSync(path.join(p.dir, 'src', '__tests__', 'fixtures'), { recursive: true });
    return { ...p, A: p.g(['rev-parse', 'main']) };
  }
  it('DP-1: only a test changed since a green full run: gates --delta proves the tip, push-check and the guard say what', async () => {
    const p = await deltaProject();
    const T = p.commit('src/__tests__/a.test.ts', 'test: a stale expectation');
    // dp1 r1 #9: only the delta run is missing, and both the push check and the guard say so.
    const before = (await p.pushCheck()).out;
    expect(before).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(before).toContain(`only tests and docs changed since the full run on ${p.A.slice(0, 7)}: run ravenseat gates --delta in the main checkout`);
    expect((await p.hook('git push origin main'))?.permissionDecisionReason).toMatch(/ravenseat gates --delta/);
    const d = (await p.gates(['--delta']));
    expect(d.stdout).toContain(`DELTA: base ${p.A.slice(0, 12)} has a green full gate run (1 commit(s) back); since then 1 test file(s), 0 doc(s)`);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`);
    expect(d.status).toBe(0);
    const words = `full gate by delta proof: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`;
    const c = (await p.pushCheck());
    expect(c.out).toContain(words);
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect(JSON.parse((await p.pushCheck('--json')).out).batch).toMatchObject({ full_gate: 'green', full_gate_proof: 'delta', delta_base: p.A, delta_tests: 3 });
    // The push guard reads the same verdict: no question about the full gate.
    expect((await p.hook('git push origin main'))).toBeNull();
    // A track's own run (a linked worktree, no --evidence) refuses: it would prove nothing.
    const wt = path.join(p.dir, '.claude', 'worktrees', 'wt');
    p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
    const own = (await p.gates(['--delta'], wt));
    expect(own.status).toBe(2);
    expect(own.stdout).toMatch(/main checkout/);
    // gates.deltaProof false: the push check needs a full run on the tip again.
    const cfgFile = String(p.env.QUEUE_CONFIG);
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, gates: { ...cfg.gates, deltaProof: false } }));
    expect((await p.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  }, 240_000);
  it('DP-1: a fixture named like a test, a source change and a forged delta entry never count', async () => {
    const p = await deltaProject();
    // The faked class: a fixture under __tests__/fixtures named like a test.
    const T = p.commit('src/__tests__/fixtures/b.test.ts', 'test: looks like a test');
    const d = (await p.gates(['--delta']));
    expect(d.status).toBe(1);
    expect(d.stdout).toMatch(/DELTA NOT POSSIBLE: .*fixture/);
    // A forged green delta entry for the tip, as the orchestrator would write it: git's diff still decides.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    const cfg = JSON.parse(fs.readFileSync(String(p.env.QUEUE_CONFIG), 'utf8'));
    const forged = GE.entry({ kind: 'delta', sha: T, base: p.A, clean: true, cleanAfter: true, exit: 0, gates: cfg.gates.quick, testsSeen: 3, setupHash: GE.setupHash(cfg.gates) });
    GE.append(GE.storeFile(p.data), forged);
    const c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    expect(c.out).toMatch(/Delta proof: not counted \(more than tests and docs changed since .*fixture/);
    expect((await p.hook('git push origin main'))?.permissionDecision).toBe('ask');
    // A source change: refused the same way.
    p.commit('src/app.js', 'feat: code');
    expect((await p.gates(['--delta'])).stdout).toMatch(/DELTA NOT POSSIBLE: .*src\/app\.js: cannot place/);
  }, 240_000);
  it('DP-4: a full run says the median of the last green full runs and prints one "still running" line per minute', async () => {
    const SLOW = 'node -e "setTimeout(() => {}, 1600)"';
    // The silent 1.6 s command is 16 test "minutes": GATE-WD's no-progress watchdog (gates.noProgressMin, same minute)
    // would stop it as STALLED, so it is off here; this test is about the progress lines. SLEEPS-1: a 0.1 s minute and
    // a 1.6 s command (was 0.2 s and 2.6 s), the same 0.6 s past the 10-minute line.
    const p = project({ minTasks: 1 }, { extra: { gates: { quick: [SLOW], full: [SLOW], noProgressMin: 0 } } });
    const row = (kind: string, sec: number, exit = 0) => JSON.stringify({ time: 't', event: 'gate', kind, gates: [SLOW], failed: [], duration_s: sec, ok: exit === 0, exit });
    fs.writeFileSync(path.join(p.data, 'times.jsonl'), [row('full', 600), row('full', 1200), row('full', 1800), row('full', 30, 1), row('quick', 5)].join('\n') + '\n');
    // A "minute" of 0.1 s (QUEUE_GATE_MINUTE_MS, for tests only).
    const run = (args: string[], env: Record<string, string> = {}) =>
      spawnAsync(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args], { env: { ...p.env, QUEUE_GATE_MINUTE_MS: '100', ...env }, cwd: p.dir });
    const full = await run(['--full']);
    expect(full.status).toBe(0);
    expect(full.stdout).toContain('Last full runs: median 20 min (the last 3 green full run(s) in the time log).');
    // dp1 r1 #14: stdout is not a terminal here (as in an agent's transcript), so one line per 5 minutes, even in the
    // main checkout: 5 and 10, never 1.
    expect(full.stdout).toMatch(/still running, 5 min: node -e/);
    expect(full.stdout).toMatch(/still running, 10 min: node -e/);
    expect(full.stdout).not.toMatch(/still running, 1 min/);
    // A quick run: the progress lines, but no median line (that is for the full run).
    const quick = await run(['--quick']);
    expect(quick.stdout).toMatch(/still running, 5 min/);
    expect(quick.stdout).not.toContain('Last full runs');
    // gates.progress is retired (SETTINGS-CUT-B): the lines are always on, so there is no off case to run.
  }, 240_000);
  it('dp1 r1 #8: a red full run records its failing test files; a delta that changed exactly those proves the tip', async () => {
    const redProject = async () => {
      const p = project({ minTasks: 1, prepush: 'npm t' }, { extra: { gates: { quick: ['node run-tests.mjs'], full: ['npm test'] } } });
      fs.writeFileSync(path.join(p.dir, 'run-tests.mjs'), RUN_TESTS);
      // dp1 r2 #2: failing files are recorded only for a plain vitest run, here `npm test` -> `vitest run`, with a stand-in
      // vitest in node_modules/.bin (ignored by git) that runs full.mjs.
      fs.writeFileSync(path.join(p.dir, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test: 'vitest run' } }));
      fs.writeFileSync(path.join(p.dir, '.gitignore'), 'node_modules/\n');
      const bin = path.join(p.dir, 'node_modules', '.bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'vitest'), '#!/bin/sh\nexec node "$(dirname "$0")/../../full.mjs" "$@"\n', { mode: 0o755 });
      fs.writeFileSync(path.join(bin, 'vitest.cmd'), '@node "%~dp0\\..\\..\\full.mjs" %*\r\n');
      // The "full suite": red with a vitest-like FAIL line while a.test.ts holds a stale expectation.
      fs.writeFileSync(
        path.join(p.dir, 'full.mjs'),
        [
          "import fs from 'node:fs';",
          "const t = fs.readFileSync('src/__tests__/a.test.ts', 'utf8');",
          "if (t.includes('stale')) { console.log(' \\u276f src/__tests__/a.test.ts (2 tests | 1 failed) 3ms'); console.log(' FAIL  src/__tests__/a.test.ts > x > y'); console.log(' Test Files  1 failed | 1 passed (2)'); process.exit(1); }",
          "console.log(' Test Files  2 passed (2)');",
        ].join('\n') + '\n',
      );
      fs.mkdirSync(path.join(p.dir, 'src', '__tests__'), { recursive: true });
      fs.writeFileSync(path.join(p.dir, 'src', '__tests__', 'a.test.ts'), 'stale\n');
      p.g(['add', '--', 'run-tests.mjs', 'full.mjs', 'src/__tests__/a.test.ts', 'package.json', '.gitignore']);
      p.g(['commit', '-q', '-m', 'the runners and a stale test']);
      p.queueMerge('A-1');
      expect((await p.gates(['--full'])).status).toBe(1);
      const A = p.g(['rev-parse', 'main']);
      const store = JSON.parse(fs.readFileSync(path.join(p.data, 'gate-evidence.json'), 'utf8'));
      expect(store.entries.at(-1)).toMatchObject({ kind: 'full', ok: false, failing_files: ['src/__tests__/a.test.ts'] });
      return { ...p, A };
    };
    const p = await redProject();
    fs.writeFileSync(path.join(p.dir, 'src', '__tests__', 'a.test.ts'), 'fixed\n');
    p.g(['commit', '-q', '-am', 'test: the stale expectation']);
    const T = p.g(['rev-parse', 'HEAD']);
    const d = (await p.gates(['--delta']));
    expect(d.stdout).toContain(`DELTA: base ${p.A.slice(0, 12)} has a red full gate run (1 commit(s) back) whose 1 failing test file(s) all changed since`);
    const words = `full RED at ${p.A.slice(0, 7)} only in 1 test file(s) changed since, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`;
    expect(d.stdout).toContain(`DELTA GREEN: ${words}`);
    expect(d.status).toBe(0);
    expect((await p.pushCheck()).out).toContain(`full gate by delta proof: ${words}`);
    // dp1 r2 #3: the failing file changed but is still stale: the quick gate reads it and is red, so nothing is proven.
    const s = await redProject();
    fs.writeFileSync(path.join(s.dir, 'src', '__tests__', 'a.test.ts'), 'stale again\n');
    s.g(['commit', '-q', '-am', 'test: still stale']);
    const still = (await s.gates(['--delta']));
    expect(still.status).toBe(1);
    expect((await s.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    // The failing file did not change (another test did): not possible, with the file named.
    const q = await redProject();
    q.commit('src/__tests__/b.test.ts', 'test: another one');
    const n = (await q.gates(['--delta']));
    expect(n.status).toBe(1);
    expect(n.stdout).toMatch(/DELTA NOT POSSIBLE: .*not every failing test file changed since \(src\/__tests__\/a\.test\.ts\)/);
  }, 240_000);
  it('dp1 item 15: only root docs changed since a green full run: READY with no delta run; gates --delta runs the quick gates', async () => {
    const p = await deltaProject();
    p.commit('README.md', 'docs: readme');
    const words = `full gate by delta proof: full GREEN at ${p.A.slice(0, 7)}, only docs since (no tests to run)`;
    const c = (await p.pushCheck());
    expect(c.out).toContain(words);
    expect(c.out).toContain('Verdict: READY (1 of 1 merged tasks).');
    expect((await p.hook('git push origin main'))).toBeNull();
    // gates --delta still runs the quick gates (lint in a real project) and is green with no test to run.
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only docs since (no tests to run)`);
  }, 240_000);
  it('dp1 r1 #13: the quick gate of a delta run gets QUEUE_GATE_BASE = the proven base A', async () => {
    // queue-, not ravenseat-gate- (a product name the temp sweep never takes): a killed run's folder goes a day later.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gate-base-'));
    temporary.push(dir);
    const seen = path.join(dir, 'base.txt').replace(/\\/g, '/');
    const p = await deltaProject(`node -e "require('fs').writeFileSync('${seen}', process.env.QUEUE_GATE_BASE || 'none')" && node run-tests.mjs`);
    p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toBe(p.A);
  }, 240_000);
  it('base1: a targeted quick gate (`--changed {base}`) gets the proven base A in its text and proves the tip; 0 tests found is no proof', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-base1-')).replace(/\\/g, '/');
    temporary.push(dir);
    const seen = `${dir}/args.txt`;
    fs.writeFileSync(`${dir}/args.cjs`, "require('node:fs').writeFileSync(process.argv[2], process.argv.slice(3).join(' '));");
    fs.writeFileSync(`${dir}/none.cjs`, "console.log('No test files found, exiting with code 0');");
    const p = await deltaProject(`node ${dir}/args.cjs ${seen} --changed {base} && node run-tests.mjs`);
    const T = p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status, d.stdout).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toBe(`--changed ${p.A}`);
    expect(d.stdout).toContain(`DELTA GREEN: full GREEN at ${p.A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`);
    // vitest --changed with --passWithNoTests found nothing: green exit, but none of the changed tests ran.
    const none = await deltaProject(`node ${dir}/none.cjs --changed {base} --passWithNoTests`);
    none.commit('src/__tests__/a.test.ts', 'test: a');
    const r = (await none.gates(['--delta']));
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/DELTA NOT PROVEN: no tests ran \(the targeted quick gate found no test related to the change since \w{7}; --passWithNoTests/);
  }, 240_000);
  it('DP-1: a delta run that writes into the tree, or runs no tests, is not proven', async () => {
    const p = await deltaProject(`node -e "require('fs').writeFileSync('left-behind.txt','x'); console.log('Tests  3 passed (3)')"`);
    p.commit('src/__tests__/a.test.ts', 'test: a');
    const d = (await p.gates(['--delta']));
    expect(d.status).toBe(1);
    expect(d.stdout).toMatch(/DELTA NOT PROVEN: the run changed the working tree/);
    expect((await p.pushCheck()).out).toMatch(/Delta proof: not counted \(the delta run on \w+ is red\)/);
    const none = await deltaProject('node -e "process.exit(0)"');
    none.commit('src/__tests__/a.test.ts', 'test: a');
    const r = (await none.gates(['--delta']));
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/DELTA NOT PROVEN: no tests ran/);
    // dp1 r2 #3: a fixed count that never names the changed test proves nothing.
    const count = await deltaProject(`node -e "console.log(' Test Files  1 passed (1)'); console.log('      Tests  3 passed (3)')"`);
    count.commit('src/__tests__/a.test.ts', 'test: a');
    const c = (await count.gates(['--delta']));
    expect(c.status).toBe(1);
    expect(c.stdout).toMatch(/DELTA NOT PROVEN: the quick gate did not show that it ran src\/__tests__\/a\.test\.ts/);
    expect((await count.pushCheck()).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  }, 240_000);
  it('BLOCKED on a red base and on external commits; owner mode keeps the owner rule', async () => {
    const p = project({ mode: 'owner', minTasks: 1 }, { red: true });
    p.queueMerge('A-1');
    p.markHealth();
    let c = (await p.pushCheck());
    expect(c.out).toContain('Verdict: BLOCKED (base is red at');
    expect(c.out).toContain('Push only when the owner has said "push".');
    const q = project({ mode: 'owner', minTasks: 1 });
    q.queueMerge('A-1');
    const own = q.commit('x.txt', 'docs: from another session', '');
    c = (await q.pushCheck());
    expect(c.code).toBe(0);
    expect(c.out).toContain(`Your commit goes along with the next push: ${own.slice(0, 8)} docs: from another session`);
    expect(c.out).not.toMatch(/external commit/i);
    expect(c.out).not.toContain('BLOCKED');
    const t = project({ minTasks: 1, mode: 'threshold' });
    t.queueMerge('A-1');
    const held = t.commit('x.txt', 'docs: from another session', '');
    c = (await t.pushCheck());
    expect(c.code).toBe(2);
    expect(c.out).toContain('Your commit is in this push and waits for your answer:');
    expect(c.out).toContain(`  ${held.slice(0, 8)}  `);
    expect(c.out).toContain(`Verdict: BLOCKED (Your commit waits, ask the owner first: ${held.slice(0, 8)} docs: from another session).`);
    t.commit('y.txt', 'docs: one more by hand', '');
    c = (await t.pushCheck());
    expect(c.code).toBe(2);
    expect(c.out).toContain('Your 2 commits are in this push and wait for your answer, oldest first:');
    // A colleague's commit is named by its author, with the verdict and the exit code as for the developer's own.
    const byKari = (r: typeof t) => r.g(['commit', '-q', '--allow-empty', '--author', 'Kari <kari@example.invalid>', '-m', 'docs: by Kari']);
    byKari(t);
    c = (await t.pushCheck());
    expect(c.code).toBe(2);
    expect(c.out).toContain('3 commits not from the queue are in this push and wait for your answer, oldest first:');
    expect(c.out).toMatch(/docs: one more by hand \(yours\)\n[\s\S]*docs: by Kari \(by Kari\)\n/);
    expect(c.out).toMatch(/Verdict: BLOCKED \(3 commits not from the queue wait, ask the owner first: .*\(yours\), .*\(yours\), [0-9a-f]{8} docs: by Kari \(by Kari\)\)\./);
    q.g(['reset', '-q', '--hard', 'HEAD~1']);
    byKari(q);
    c = (await q.pushCheck());
    expect(c.code).toBe(0);
    expect(c.out).toContain('0 from the orchestrator, 1 not from the queue.');
    expect(c.out).toMatch(/Commit by Kari, not from the queue, goes along with the next push: [0-9a-f]{8} docs: by Kari/);
    expect(c.out).not.toContain('Your commit');
  }, 240_000);
});

// IN-20 FL-4: after a merge and in the pulse, one quiet line on what is held, once per new base tip, never a question.
describe('the held-push line (IN-20 FL-4)', { concurrent: true, timeout: 240_000 }, () => {
  it('orchestrator pulse prints it once per new tip, never as a question', async () => {
    const p = project({ mode: 'owner', minTasks: 5 });
    const pulse = async () =>
      (await spawnAsync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'orchestrator', 'pulse', '--session', 't'], {
        env: { ...p.env, DISABLE_UPDATES: '1' }, cwd: p.dir,
      })).stdout;
    p.queueMerge('A-1');
    const first = (await pulse());
    expect(first).toContain('3 commits held on main, not pushed');
    expect(first).not.toMatch(/when ready|git push/);
    expect(first).not.toMatch(/held on main.*\?/);
    // The same tip: said once, not again every round.
    expect((await pulse())).not.toContain('held on main');
    p.queueMerge('A-2');
    expect((await pulse())).toContain('6 commits held on main');
  }, 240_000);
});

/**
 * DP-5: a project with push.ciProof on, one merged task, and a stand-in for gh (QUEUE_CI_GH): it logs each call and
 * answers with runs.json, as a module (push-check imports it) and as a script (the push guard runs it as a child
 * process with gh's 4 s limit); with hang.flag present the script never answers. Never the real gh. The remote's URL
 * is set to a GitHub one after the first push (gh gets --repo from it; nothing is pushed again here).
 */
function ciProject(push: object = {}) {
  const p = project(
    { minTasks: 1, ciProof: true, ciProofWorkflows: ['CI'], prepush: 'npm t', ...push },
    { extra: { gates: { full: ['node -e "process.exit(0)"'] }, agentGuard: { enabled: true, queueRules: false } } },
  );
  p.queueMerge('A-1');
  p.g(['remote', 'set-url', 'origin', 'https://github.com/acme/app.git']);
  const tip = p.g(['rev-parse', 'main']);
  const fake = path.join(p.root, 'fake-gh');
  fs.mkdirSync(fake);
  const runsFile = path.join(fake, 'runs.json');
  const callsFile = path.join(fake, 'calls.jsonl');
  const hangFile = path.join(fake, 'hang.flag');
  fs.writeFileSync(
    path.join(fake, 'gh.mjs'),
    [
      "import fs from 'node:fs';",
      `const answer = (args) => { fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n'); return { code: 0, out: fs.readFileSync(${JSON.stringify(runsFile)}, 'utf8') }; };`,
      'export default answer;',
      "if (String(process.argv[1] ?? '').endsWith('gh.mjs')) {",
      `  if (fs.existsSync(${JSON.stringify(hangFile)})) setInterval(() => {}, 1000);`,
      '  else { const r = answer(process.argv.slice(2)); process.stdout.write(r.out); process.exitCode = r.code; }',
      '}',
    ].join('\n'),
  );
  p.env.QUEUE_CI_GH = path.join(fake, 'gh.mjs');
  // PUSH-PROOF-CMD-1: the remote is a GitHub URL now, so push-check's ls-remote stands in with a file (absent: unread).
  p.env.QUEUE_REMOTE_HEADS = path.join(fake, 'heads.txt');
  const runs = (x: Record<string, unknown> = {}) =>
    fs.writeFileSync(
      runsFile,
      JSON.stringify([{ databaseId: 5, name: 'CI', workflowName: 'CI', workflowDatabaseId: 100, event: 'push', status: 'completed', conclusion: 'success', headSha: tip, ...x }]),
    );
  const callList = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const calls = () => callList().length;
  const hang = () => fs.writeFileSync(hangFile, '1');
  return { p, tip, runs, calls, callList, hang, agent: { agent_type: 'general-purpose', agent_id: 'a1' } };
}

// Not concurrent, so it runs after the concurrent describes above, on its own: it bounds the hook's wall time, which
// the tests running at the same time would stretch (TEST-HEAVY-1). ciProject is at the top level for it.
describe('push-check batch status: the gh time limit (alone)', { timeout: 240_000 }, () => {
  it('dp5 fix round 1 L3: a gh that hangs past the guard\'s 4 s limit is no proof: the main session is asked, an agent denied', async () => {
    const { p, runs, hang, agent } = ciProject();
    runs();
    hang();
    const started = Date.now();
    const h = (await p.hook('git push origin main'));
    expect(h?.permissionDecision).toBe('ask');
    expect(h.permissionDecisionReason).toContain('push-check says BLOCKED for main at');
    expect((await p.hook('git push origin main', agent))?.permissionDecision).toBe('deny');
    // Each hook run waited for the limit, not for the stand-in (it never ends by itself), and stayed inside the 10 s.
    expect(Date.now() - started).toBeLessThan(2 * 10_000);
  }, 240_000);
});

// cicd-RV47 (QUOTEPATH-2 review light L1): the behaviour the GATE-23 source scan (tests/guards/gate-23.test.mjs) stands
// in for. A path with a non-ASCII letter comes back from a git path list as written through lib/queueGit.js makeGit (the
// runner readBatch uses, with core.quotepath=off), and C-quoted without it, so no path rule would match it.
describe('a non-ASCII file name in a git path list (GATE-23)', { timeout: 60_000 }, () => {
  it('makeGit lists it as written; git with core.quotepath on C-quotes it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-quotepath-'));
    temporary.push(dir);
    // No GIT_* variable of the outer run (a hook's GIT_DIR or GIT_INDEX_FILE would point git at another repo).
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_INDEX_FILE;
    delete env.GIT_WORK_TREE;
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
    copyRepo(dir, { branch: 'main', files: { 'src/a.js': 'a\n' }, message: 'one' });
    const name = 'src/blåbær-ø.js';
    fs.writeFileSync(path.join(dir, name), 'b\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'two');
    const run = G.makeGit(dir);
    expect(String(run(['diff', '--name-only', 'HEAD~1', 'HEAD'])).split(/\r?\n/).filter(Boolean)).toEqual([name]);
    expect(String(run(['ls-files'])).split(/\r?\n/).filter(Boolean)).toContain(name);
    const quoted = git('-c', 'core.quotepath=on', 'diff', '--name-only', 'HEAD~1', 'HEAD').trim();
    expect(quoted).not.toBe(name);
    expect(quoted.startsWith('"')).toBe(true);
  });
});

// ---- GITFLOW-1: the Queue-Task trailer against a temporary repo -----------------------------------------------------
// (1) a queue merge made the way merge-track.mjs makes it carries the trailer and keeps its subject; (2) a one-parent
// commit with the trailer (a squash merge) is counted by the push batch and push-check's classification, found by undo
// (and reverted without -m 1) and named by bisect; (3) an old merge without the trailer is still found from its subject.
// The pure rules are in queueTaskTrailer.test.ts, undoMerge.test.ts and bisect.test.ts.
// TAG-GUARD-EASE-1 with real git (the rules are in pushYes.test.ts): what counts as the main folder of the repo.
describe('a tag push behind a cd: the main folder is the one with the shared git folder', { timeout: 60_000 }, () => {
  it('counts from the main tree and from a worktree of it, not with a cd into the worktree or another repo', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-tag-cd-'));
    temporary.push(root);
    const main = path.join(root, 'main tree');
    const other = path.join(root, 'other');
    const tree = path.join(root, 'tree');
    copyRepo(main);
    copyRepo(other);
    execFileSync('git', ['-C', main, ...ID, 'tag', 'v1.0.0'], { stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['-C', main, ...ID, 'worktree', 'add', '-q', '--detach', tree], { stdio: 'ignore', windowsHide: true });
    const tip = String(G.makeGit(main)(['rev-parse', 'v1.0.0'])).trim();
    const transcript = path.join(root, 'session.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Push' } })}\n`);
    const ok = (cwd: string, folder: string) => PB.pushYesCheck({ transcript, folderOf: () => root, command: `cd "${folder}" && git push origin v1.0.0`, kind: 'tag', name: 'v1.0.0', tip, git: G.makeGit(cwd) }).ok;
    expect([ok(main, main), ok(tree, main)]).toEqual([true, true]);
    expect([ok(main, tree), ok(tree, tree), ok(main, other), ok(other, main), ok(main, root)]).toEqual([false, false, false, false, false]);
    // The repo's own tag names: a "push" to a question about `nightly` is about it once the repo has that tag.
    const asks = { type: 'assistant', uuid: 'a1', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Shall I push nightly?' }] } };
    fs.writeFileSync(transcript, `${JSON.stringify(asks)}\n${fs.readFileSync(transcript, 'utf8')}`);
    expect(ok(main, main)).toBe(true);
    execFileSync('git', ['-C', main, ...ID, 'tag', 'nightly'], { stdio: 'ignore', windowsHide: true });
    expect(ok(main, main)).toBe(false);
  });
});

describe('the Queue-Task trailer in a temporary repo (GITFLOW-1)', { timeout: 240_000 }, () => {
  const UM = require('../../../../plugin/scripts/orchestrator/lib/undoMerge.js');
  const B = require('../../../../plugin/scripts/orchestrator/lib/bisect.js');
  const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
  /** main pushed once, then: an old merge without the trailer (O-1), a merge-track merge (M-1), a squash commit (S-1). */
  function trailerRepo() {
    const r = makeRepo();
    const g = (args: string[]) => r.g(args);
    const write = (file: string) => {
      fs.writeFileSync(path.join(r.dir, file), `${file}\n`);
      g(['add', '--', file]);
    };
    const branchWork = (id: string) => {
      g(['checkout', '-q', '-B', `queue/${id}`, 'main']);
      write(`${id}.txt`);
      g(['commit', '-q', '-m', `feat: ${id}`]);
      g(['checkout', '-q', 'main']);
    };
    branchWork('O-1');
    g(['merge', '-q', '--no-ff', '--no-edit', 'queue/O-1']);
    branchWork('M-1');
    const message = PB.withTaskTrailer(BM.messageFor({ branch: 'queue/M-1' }, { into: 'main', config: {} }), 'M-1');
    g(['merge', '-q', '--no-ff', '-m', message, 'queue/M-1']);
    const merge = g(['rev-parse', 'HEAD']);
    write('S-1.txt');
    g(['commit', '-q', '-m', 'feat(api): the squashed work\n\nQueue-Task: S-1']);
    const squash = g(['rev-parse', 'HEAD']);
    return { ...r, merge, squash };
  }

  it('a queue merge carries the trailer with its subject unchanged; a squash commit and an old merge are found everywhere', async () => {
    const r = trailerRepo();

    // (1) The merge commit: subject unchanged, the trailer read by git's own trailer parser, two parents.
    expect(r.g(['log', '-1', '--format=%s', r.merge])).toBe("Merge branch 'queue/M-1'");
    expect(r.g(['log', '-1', `--format=${PB.TASK_TRAILER_FORMAT}`, r.merge])).toBe('M-1');
    expect(r.g(['rev-list', '--parents', '-n', '1', r.merge]).split(' ')).toHaveLength(3);

    // (2)+(3) The push batch counts all three tasks (the push guard and push-check read the same summarize).
    expect(r.read()?.tasks).toEqual(['O-1', 'M-1', 'S-1']);

    // push-check's classification (queueGit reads %B): the squash commit is queue work, not external.
    const git = G.makeGit(r.dir);
    const line = G.classify(git, G.readFirstParents(git, { from: 'origin/main', to: 'main' }), { from: 'origin/main' });
    const bySha = new Map(line.map((c: { sha: string }) => [c.sha, c]));
    expect(bySha.get(r.squash)).toMatchObject({ source: 'queue', queue_id: 'S-1' });
    expect(bySha.get(r.merge)).toMatchObject({ source: 'queue', queue_id: 'M-1' });
    expect(C.pushPlan(line).externalOnes).toEqual([]);

    // undo: the log in LOG_FORMAT finds all three; the squash commit is single and not refused.
    const rows = UM.parseLog(r.g(['log', '--first-parent', `--format=${UM.LOG_FORMAT}`, 'refs/heads/main']));
    const old = UM.findMerge({ id: 'O-1', rows, prefix: 'queue/' });
    expect(old).toMatchObject({ source: 'merge log', single: false });
    expect(rows[old.index].parents).toHaveLength(2);
    expect(UM.findMerge({ id: 'M-1', rows, prefix: 'queue/' })).toMatchObject({ sha: r.merge, single: false });
    const found = UM.findMerge({ id: 'S-1', rows, prefix: 'queue/' });
    expect(found).toMatchObject({ sha: r.squash, index: 0, single: true });
    const parents = rows[found.index].parents.length;
    expect(parents).toBe(1);
    const facts = {
      id: 'S-1', base: 'main', root: r.dir, head: 'main', dirty: [], inProgress: [], cutOff: false,
      status: 'done', found, inBase: true, parents, alreadyUndone: null,
    };
    expect(UM.refusal(facts)).toBeNull();
    // Without the trailer a one-parent commit is still refused (a fast-forward), as before.
    expect(UM.refusal({ ...facts, found: { ...found, single: false } })).toMatch(/not a merge commit/);

    // bisect names the task of each commit from the log line runBisect reads.
    const culprit = (sha: string) => {
      const f = r.g(['log', '-1', `--format=%H%x1f%P%x1f%s%x1f${PB.TASK_TRAILER_FORMAT}`, sha]).split('\x1f');
      return B.culpritOf({ sha, parents: f[1].trim().split(/\s+/).filter(Boolean), subject: f[2], trailer: f[3] ?? '' }, [], 'queue/')?.id ?? null;
    };
    expect(culprit(r.squash)).toBe('S-1');
    expect(culprit(r.merge)).toBe('M-1');
    expect(culprit(rows[old.index].sha)).toBe('O-1');

    // The revert of the squash commit: no -m 1 (git refuses -m on a non-merge), the file is gone afterwards.
    const args = UM.revertArgs(r.squash, parents);
    expect(args).not.toContain('-m');
    r.g(args);
    r.g(['commit', '-q', '-m', UM.commitMessage({ id: 'S-1', sha: r.squash, subject: 'feat(api): the squashed work', parents })]);
    expect(fs.existsSync(path.join(r.dir, 'S-1.txt'))).toBe(false);
    expect(fs.existsSync(path.join(r.dir, 'M-1.txt'))).toBe(true);
  });
});
