// =============================================================
// resumeProof.test.ts: a new orchestrator session goes on from what the commands print, without the old chat
// (RESUME-PROOF-1, owner 24.12).
//
// What is new here: the other files know the state they start from (rt07 runs `merge --resume` itself after a kill, rt24
// brings one task to done after a cold death, queueMergeResume injects the merge runner). Here the facts are read out of
// takeover, show, state, resolutions, handover show and the text the SessionStart hook injects, and the next command is
// taken from the output (printedCommand), never written by hand.
//
// One queue for the whole file, built once in beforeAll in a temporary folder and repo, in the state a full restart
// leaves: RUN runs (a started agent with no stop row), DEL has delivered and is not received, PARK is parked, the owner
// said yes to one question and no to another, MRG is received, and REV is received with one of its two reviewers
// reported. The cases go on from each other in the order they are written: run the file whole, never one case with -t.
// The last case is red when a scenario did not run to its end, so a skipped scenario never passes in silence.
//
// Only the agents are fake (transcripts and time log rows); git, the CLI, prepare-track, the gates, the merge and the
// hooks are the real processes. They start with async spawn: a row of blocking spawnSync calls holds the worker past
// vitest's 60 s RPC limit (seen here: "Timeout calling onTaskUpdate" with every test green).
// =============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cleanEnvNoGit } from './helpers/runNode';
import { FIXTURE_CAP_MS, killTree, ownTree, project, RUN_MARK, SCRIPTS, task, tmp } from './redteam/project';

type Run = { code: number | null; out: string };

/** The last stop for one process; the scenarios take well under a minute each alone, minutes with every core busy. */
const STEP_MS = 170_000;
const CASE_MS = 600_000;
const PARK_REASON = 'waits for the new price list';
const RULE = `No new settings without the owner (${RUN_MARK})`;
const SCENARIOS = ['full restart', 'crash in a merge', 'cut-off review'];
/** The scenarios that ran to their last line. */
const proved: string[] = [];

/** The base gate: green, but while the hold file exists and MRG's file is on main it says so and waits to be killed. */
function holdingGate() {
  const dir = tmp('proof-gate-');
  const hold = path.join(dir, 'hold');
  const started = path.join(dir, 'started');
  const file = path.join(dir, 'gate.cjs');
  fs.writeFileSync(
    file,
    `const fs = require('fs');\n` +
      `if (fs.existsSync(${JSON.stringify(hold)}) && fs.existsSync('lib/MRG.ts')) { fs.writeFileSync(${JSON.stringify(started)}, 'x'); setInterval(() => {}, 1000); setTimeout(() => process.exit(1), ${FIXTURE_CAP_MS}); }\n`,
  );
  return { command: `node "${file}"`, hold, started };
}

const gate = holdingGate();
const p = project({
  // missingStop: the merge stops for a reviewer that has not reported (the default only warns, and then merges).
  config: { baseGate: { commands: [gate.command] }, review: { missingStop: true } },
  tasks: [task('RUN'), task('DEL'), task('MRG'), task('REV', { class: 'D+' }), task('PARK'), task('ASK', { depends_on: ['DEL'] })],
});
const scratch = path.join(p.folder, 'scratch');
const agentsDir = path.join(p.folder, 'transcripts', 'old-session', 'subagents');
const env = cleanEnvNoGit({
  ...Object.fromEntries(Object.entries(p.env).filter(([k]) => k.startsWith('QUEUE_'))),
  QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
  QUEUE_LOAD: 'free=100,cpu=5',
  RAVENSEAT_CLAUDE_DIR: path.join(p.folder, 'claude'),
  RAVENSEAT_MANAGED_CLAUDE_MD: '',
  RAVENSEAT_INSTRUCTIONS_TOP: p.folder,
});

function node(file: string, args: string[], { input = '', cwd = p.repo } = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(SCRIPTS, file), ...args], { cwd, env, timeout: STEP_MS, windowsHide: true });
    ownTree(child);
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(input);
  });
}
const cli = (...args: string[]) => node('queue.mjs', args);
async function ok(...args: string[]) {
  const r = await cli(...args);
  expect(r.code, `${args.join(' ')}\n${r.out}`).toBe(0);
  return r.out;
}
const takeover = async () => (await node('queue-takeover.mjs', [])).out;

/** The words after `ravenseat` in the command a text prints: `head` is its start, a --scratchpad path stays one word. */
function printedCommand(out: string, head: string, flags = ''): string[] {
  const m = out.match(new RegExp(`ravenseat (${head})${flags}`));
  expect(m, `no printed command "${head}${flags}" in:\n${out}`).not.toBeNull();
  const [words, value] = [m![1], m![2]];
  return [...words.split(' '), ...(value ? ['--scratchpad', value.trim()] : [])];
}

const at = () => new Date().toISOString();
const transcript = (agent: string, lines: object[]) => {
  fs.mkdirSync(agentsDir, { recursive: true });
  const file = path.join(agentsDir, `agent-${agent}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
};
const said = (content: string) => ({ type: 'user', timestamp: at(), message: { role: 'user', content } });

/** A reviewer of REV started with `message`; without an `answer` it was cut off: a start row and no report. */
function reviewer(type: string, agent: string, message: string, answer?: string) {
  expect(message, type).toMatch(/Review binding: commit [0-9a-f]{40}, review round 1/);
  const row = { time: at(), wave: 'queue', track: 'REV', agent_id: agent, agent_type: type };
  const rows: object[] = [{ ...row, event: 'start' }];
  if (answer) rows.push({ ...row, event: 'done', tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' });
  fs.appendFileSync(path.join(p.folder, 'times.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  transcript(agent, [said(message), ...(answer ? [{ type: 'assistant', timestamp: at(), message: { content: [{ type: 'text', text: answer }] } }] : [])]);
}

const attemptsOf = async (id: string) =>
  (JSON.parse(await ok('attempt', 'list', id, '--json')).attempts as { id: string; state: string }[]).map((x) => [x.id, x.state]);
const mergesOf = (id: string) => p.g(['log', '--merges', '--format=%s', 'main']).split('\n').filter((s) => s.includes(`queue/${id}`));
const main = () => p.g(['rev-parse', 'main']);
/** The locks and merge states left in the data folder. */
const leftHeld = () => fs.readdirSync(p.folder).filter((n) => /^(\.mergeLock|merge\.lock|\.lockState|merge-state-.*)$/.test(n));

beforeAll(async () => {
  await ok('orchestrator', 'pulse', '--session', 'old');
  // RUN: started, its worktree made by prepare-track, its agent's start row written; the restart ends it with no stop row.
  await ok('start', 'RUN', '--scratchpad', scratch);
  const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-RUN');
  p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
  expect((await node('prepare-track.mjs', ['RUN', '--scratchpad', scratch], { cwd: wt })).out).toMatch(/^READY RUN:/m);
  const run = transcript('run1', [said(`Read ${path.join(scratch, 'prompt-RUN.md')} and follow it.`)]);
  const start = { hook_event_name: 'SubagentStart', agent_id: 'run1', agent_type: 'ravenseat:track', agent_transcript_path: run };
  expect((await node('hook-time.mjs', [], { input: JSON.stringify(start) })).code).toBe(0);

  for (const id of ['MRG', 'REV', 'DEL']) p.localDelivers(id);
  // localDelivers writes the report before the start time; a real report is newer than its start.
  const later = Date.now() / 1000 + 5;
  fs.utimesSync(path.join(scratch, 'DEL', 'track-result.md'), later, later);
  await ok('receive', 'MRG', '--scratchpad', scratch);
  const received = await ok('receive', 'REV', '--scratchpad', scratch);
  const messageOf = (type: string) => received.match(new RegExp(`subagent_type=ravenseat:${type} [^\\r\\n]*?message: ([^\\r\\n]+)`))?.[1] ?? '';
  reviewer('reviewer', 'rev1', messageOf('reviewer'), 'FINDINGS H=0 M=0 L=0');
  reviewer('reviewer-security', 'rev2', messageOf('reviewer-security'));

  await ok('park', 'PARK', '--reason', PARK_REASON, '--by', 'owner');
  for (const [id, text, answer] of [
    ['Q-FORMAT', 'Which export format?', 'Yes, build csv'],
    ['Q-CLOUD', 'Send the export to a cloud store too?', 'No, nothing leaves this machine'],
  ]) {
    await ok('question', id, '--text', text, '--category', 'product', '--context', 'The export needs it.', '--if-yes', 'it is built', '--if-no', 'it is not built', '--recommendation', 'yes');
    await ok('resolve', id, '--answer', answer, '--by', 'owner');
  }
  await ok('handover', 'rule', RULE);
}, CASE_MS);

describe('scenario 1: a full restart', () => {
  it('takeover, show and the injected session text name the running and the delivered tasks', async () => {
    const picture = await takeover();
    expect(picture).toMatch(/^ +RUN +running .*uncommitted 0 +→ (?!.*DELIVERED)/m);
    expect(picture).toMatch(/^ +DEL +running .*→ DELIVERED \(track-result\.md DONE\)/m);
    expect(picture).toMatch(/^ +MRG +review .*→ DELIVERED \(review\)/m);
    const show = await ok('show');
    expect(show).toMatch(/^ACTIVE \(4\):/m);
    for (const [id, status] of [['RUN', 'running'], ['DEL', 'running'], ['MRG', 'review'], ['REV', 'review']])
      expect(show).toMatch(new RegExp(`^ +${id} +${status} `, 'm'));

    // The new session takes the role with its first pulse (hook-context binds the session that ran it); from then on the
    // SessionStart hook injects the state. Before that it gives the owner's rules only.
    const file = path.join(p.folder, 'new-session.jsonl');
    const call = { type: 'tool_use', name: 'Bash', input: { command: 'ravenseat orchestrator pulse' } };
    fs.writeFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: at(), message: { content: [call] } })}\n`);
    const session = { session_id: 'new-session', transcript_path: file, cwd: p.repo };
    const injected = async () => {
      const r = await node('hook-after-compact.mjs', [], { input: JSON.stringify({ ...session, hook_event_name: 'SessionStart', source: 'compact' }) });
      expect(r.code, r.out).toBe(0);
      return JSON.parse(r.out).hookSpecificOutput.additionalContext as string;
    };
    const before = await injected();
    expect(before).toContain('Not the bound orchestrator');
    expect(before).toContain(RULE);
    await ok('orchestrator', 'pulse', '--session', `new ${RUN_MARK}`);
    expect((await node('hook-context.mjs', [], { input: JSON.stringify({ ...session, hook_event_name: 'UserPromptSubmit', prompt: 'go on' }) })).code).toBe(0);
    const text = await injected();
    expect(text).toContain('Active tasks (4): RUN (running) Task RUN; DEL (running) Task DEL; MRG (review) Task MRG; REV (review) Task REV');
    expect(text).toContain(RULE);
  }, CASE_MS);

  it('state names the parked task with its reason; resolutions and the handover give what the owner decided and refused', async () => {
    expect(await ok('show')).toMatch(/1 parked/);
    const state = JSON.parse(await ok('state')) as { parked: number; blocked: { id: string; blockers: string[] }[] };
    expect(state.parked).toBe(1);
    expect(state.blocked.find((b) => b.id === 'PARK')?.blockers).toEqual([`parked by owner: ${PARK_REASON} (ravenseat continue PARK)`]);
    const answers = await ok('resolutions');
    expect(answers).toMatch(/^Q-FORMAT .* by owner .*\n +question: Which export format\?\r?\n +answer: Yes, build csv/m);
    expect(answers).toMatch(/^Q-CLOUD .* by owner .*\n +question: Send the export to a cloud store too\?\r?\n +answer: No, nothing leaves this machine/m);
    expect(await ok('handover', 'show')).toContain(RULE);
  }, CASE_MS);

  it('a second session that starts RUN again is refused, and RUN keeps its one attempt', async () => {
    expect(await attemptsOf('RUN')).toEqual([['a1', 'running']]);
    const start = await cli('start', 'RUN');
    expect(start.code).not.toBe(0);
    expect(start.out).toMatch(/RUN cannot be started: status running/);
    const fill = await cli('fill', '--ids', 'RUN', '--scratchpad', scratch);
    expect(fill.code).not.toBe(0);
    expect(fill.out).toMatch(/RUN: attempt a1 is running \(agent run1\), so a new one cannot start/);
    expect(await attemptsOf('RUN')).toEqual([['a1', 'running']]);
    expect(p.taskOf('RUN')?.status).toBe('running');
  }, CASE_MS);

  it('the printed next step receives the delivered task, and nothing else starts', async () => {
    const pulse = await cli('pulse-check');
    const next = printedCommand(pulse.out, 'receive DEL', ' --scratchpad ([^\\r\\n]+)');
    await ok(...next);
    expect(p.taskOf('DEL')?.status).toBe('review');
    expect(await ok('deliveries')).not.toMatch(/^DEL /m);
    expect(['RUN', 'PARK', 'ASK'].map((id) => p.taskOf(id)?.status)).toEqual(['running', 'waiting', 'waiting']);
    proved.push('full restart');
  }, CASE_MS);
});

describe('scenario 2: a crash in the middle of a merge', () => {
  it('the printed next step finishes the merge once: no lost or doubled commit, no lock held by nothing', async () => {
    // main moved on while the track ran: this commit must survive, and the merged tree is new, so the gates really run.
    fs.writeFileSync(path.join(p.repo, 'tsconfig.base.json'), '{}\n');
    p.g(['add', '--', 'tsconfig.base.json']);
    p.g(['commit', '-q', '-m', 'main moved on', '--', 'tsconfig.base.json']);
    const moved = main();
    const tip = p.g(['rev-parse', 'queue/MRG']);

    fs.writeFileSync(gate.hold, 'x');
    const child = spawn(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'merge', 'MRG', '--scratchpad', scratch], {
      cwd: p.repo,
      env,
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      windowsHide: true,
    });
    ownTree(child);
    const exited = new Promise((r) => child.on('exit', r));
    const until = Date.now() + STEP_MS;
    while (!fs.existsSync(gate.started) && child.exitCode === null && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    // Only while this child has not exited is the pid still its own.
    if (child.exitCode === null && child.signalCode === null) killTree(child.pid!);
    await exited;
    fs.rmSync(gate.hold);
    // The crash is real: the merge commit is on main, the task is not done, and the dead merge left its lock and state.
    expect(fs.existsSync(gate.started), 'the merge never reached the gate it is killed in').toBe(true);
    expect(mergesOf('MRG')).toHaveLength(1);
    expect(p.taskOf('MRG')?.status).toBe('review');
    expect(leftHeld()).toEqual(expect.arrayContaining(['.mergeLock', 'merge-state-MRG.json']));
    const merged = main();

    // The new session sees MRG in review and merges it; the refusal prints the command that finishes it.
    expect(await ok('show')).toMatch(/^ +MRG +review /m);
    const again = await cli('merge', 'MRG', '--scratchpad', scratch);
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/MRG is still in review: the merge was cut off before the end/);
    expect(main()).toBe(merged);
    const next = printedCommand(again.out, 'merge MRG --resume');
    await ok(...next);

    expect(p.taskOf('MRG')?.status).toBe('done');
    expect(main()).toBe(merged);
    expect(mergesOf('MRG')).toHaveLength(1);
    for (const sha of [moved, tip]) expect(p.g(['merge-base', '--is-ancestor', sha, 'main'])).toBe('');
    expect(p.g(['log', '--format=%s', 'main']).split('\n').filter((s) => s === 'feat: MRG')).toHaveLength(1);
    expect(p.g(['show', 'main:lib/MRG.ts'])).toBe('from the track');
    expect(leftHeld()).toEqual([]);
    // Followed once more, the same step changes nothing.
    expect(await ok(...next)).toContain('MRG is done; nothing to resume.');
    expect(main()).toBe(merged);
    expect(await attemptsOf('RUN')).toEqual([['a1', 'running']]);
    proved.push('crash in a merge');
  }, CASE_MS);
});

describe('scenario 3: a review cut off after one of two reviewers had reported', () => {
  it('the merge asks only for the missing reviewer, and with its report the task merges once', async () => {
    const before = main();
    const stop = await cli('merge', 'REV', '--scratchpad', scratch);
    expect(stop.code).not.toBe(0);
    const asked = /no FINDINGS report after the last receive from ([^(]+) \(/.exec(stop.out)?.[1].split(', ');
    expect(asked, stop.out).toEqual(['reviewer-security']);
    expect(main()).toBe(before);
    expect(p.taskOf('REV')?.status).toBe('review');

    // "run each and let it answer": the package `show` names holds that reviewer's prompt with the review binding.
    const pkg = /^review_package: (.+)$/m.exec(await ok('show', 'REV'))![1].trim();
    const prompt = path.join(pkg, `reviewer-${asked![0]}.md`);
    const binding = /Review binding: [^\r\n]+/.exec(fs.readFileSync(prompt, 'utf8'))?.[0] ?? '';
    reviewer(asked![0], 'rev3', `Your review task is in ${prompt}: read it first and follow it. ${binding}`, 'FINDINGS H=0 M=0 L=0');

    await ok('merge', 'REV', '--scratchpad', scratch);
    expect(p.taskOf('REV')?.status).toBe('done');
    expect(mergesOf('REV')).toHaveLength(1);
    expect(p.g(['show', 'main:lib/REV.ts'])).toBe('from the track');
    expect(leftHeld()).toEqual([]);
    proved.push('cut-off review');
  }, CASE_MS);
});

describe('the proof itself', () => {
  it('every scenario ran to its end, and nothing was written to a real queue', () => {
    expect(proved, 'a scenario that was skipped or stopped is not proved').toEqual(SCENARIOS);
    // Every place the commands were given is in this run's temporary folder.
    for (const key of ['QUEUE_FOLDER', 'QUEUE_CONFIG', 'QUEUE_GIT', 'QUEUE_ROOT', 'QUEUE_TIME_LOG', 'QUEUE_SCRATCHPAD', 'QUEUE_TRANSCRIPTS'])
      expect(env[key], key).toContain(RUN_MARK);
    // The run's mark is in what this file wrote (the control), and in no data file of the checkout's own queue: the main
    // tree's and this worktree's. Other sessions may write there meanwhile, so the mark is looked for, not a change.
    const holdsMark = (file: string) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(RUN_MARK);
    const names = ['queue.json', 'handover.json', 'orchestrator.json'];
    expect(names.map((n) => holdsMark(path.join(p.folder, n)))).toEqual([true, true, true]);
    const tree = path.resolve(__dirname, '..', '..', '..');
    const common = execFileSync('git', ['-C', tree, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { env: cleanEnvNoGit(), encoding: 'utf8', windowsHide: true });
    const real = [tree, path.dirname(common.trim())].flatMap((root) => ['scripts/.queue', '.ravenseat'].flatMap((d) => names.map((n) => path.join(root, d, n))));
    expect(real.filter(holdsMark)).toEqual([]);
  });
});
