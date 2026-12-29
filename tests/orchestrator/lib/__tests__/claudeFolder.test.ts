// =============================================================
// claudeFolder.test.ts: Ravenseat finds Claude Code's folder where Claude Code keeps it (GitHub issue #6).
//
// With CLAUDE_CONFIG_DIR set, Claude Code writes its transcripts to <CLAUDE_CONFIG_DIR>/projects/<slug>, not to
// ~/.claude/projects. Before the fix the transcript readers looked only in ~/.claude, so they found no agent: the board
// showed "reviews 0/n", the review gate could stop a merge on that count, and show flagged live tracks STARTED WITHOUT
// AGENT. Here a fake agent transcript sits in a temporary CLAUDE_CONFIG_DIR (the home folder is empty) and every
// reader must find it: transcriptsDir, cli/events.mjs and cli/tracks.mjs (the agent check behind STARTED WITHOUT AGENT
// and the agent count per session), and lib/trackActivity.js (the reader behind the board's review count).
// No real transcripts: every file is a one-line stand-in in a temporary folder.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const F = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/folder.js');
const T = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/transcript.js');
const FP = require('../../../../plugin/scripts/orchestrator/lib/claudeFingerprint.js');

const temps: string[] = [];
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-cfolder-'));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** Runs an ESM snippet in a child with an empty home and only the given Claude folder variables. */
function child(code: string, home: string, extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  delete env.QUEUE_TRANSCRIPTS;
  for (const k of ['CLAUDE_CONFIG_DIR', 'RAVENSEAT_CLAUDE_DIR']) if (!(k in extra)) delete env[k];
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: ORCH });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').pop() as string);
}
const url = (rel: string) => pathToFileURL(path.join(ORCH, rel)).href;

describe('the Claude folder (issue #6)', () => {
  it('claudeDir is RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then <home>/.claude; the fingerprint re-exports it', () => {
    expect(F.claudeDir({ RAVENSEAT_CLAUDE_DIR: '/a', CLAUDE_CONFIG_DIR: '/b' }, '/h')).toBe('/a');
    expect(F.claudeDir({ CLAUDE_CONFIG_DIR: '/b' }, '/h')).toBe('/b');
    expect(F.claudeDir({ CLAUDE_CONFIG_DIR: '' }, '/h')).toBe(path.join('/h', '.claude'));
    expect(F.claudeDir({}, '/h')).toBe(path.join('/h', '.claude'));
    expect(FP.claudeDir).toBe(F.claudeDir);
  });

  it('claudeDirs lists the active folder and <home>/.claude once each', () => {
    expect(F.claudeDirs({}, '/h')).toEqual([path.join('/h', '.claude')]);
    expect(F.claudeDirs({ CLAUDE_CONFIG_DIR: '/cfg' }, '/h')).toEqual(['/cfg', path.join('/h', '.claude')]);
    expect(F.claudeDirs({ CLAUDE_CONFIG_DIR: path.join('/h', '.claude') }, '/h')).toEqual([path.join('/h', '.claude')]);
  });

  it('transcriptsDir follows CLAUDE_CONFIG_DIR; QUEUE_TRANSCRIPTS still wins (also empty)', () => {
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg' }, home: '/h' })).toBe(
      path.join('/cfg', 'projects', '-srv-r'),
    );
    expect(T.transcriptsDir('/srv/r', { env: { RAVENSEAT_CLAUDE_DIR: '/rs', CLAUDE_CONFIG_DIR: '/cfg' }, home: '/h' })).toBe(
      path.join('/rs', 'projects', '-srv-r'),
    );
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg', QUEUE_TRANSCRIPTS: '/x' }, home: '/h' })).toBe('/x');
    expect(T.transcriptsDir('/srv/r', { env: { CLAUDE_CONFIG_DIR: '/cfg', QUEUE_TRANSCRIPTS: '' }, home: '/h' })).toBe('');
  });

  it('with CLAUDE_CONFIG_DIR set, events, tracks and trackActivity find the agent there (not in the empty home)', () => {
    const home = temp();
    const cfg = temp();
    const code = `
      const c = await import(${JSON.stringify(url('cli/context.mjs'))});
      const e = await import(${JSON.stringify(url('cli/events.mjs'))});
      const t = await import(${JSON.stringify(url('cli/tracks.mjs'))});
      const { createRequire } = await import('node:module');
      const req = createRequire(${JSON.stringify(path.join(ORCH, 'x.js'))});
      const ACT = req('./lib/trackActivity.js');
      const path = await import('node:path');
      const fs = await import('node:fs');
      const slug = c.MAIN_TREE.replace(/[^A-Za-z0-9]/g, '-');
      const dir = path.join(${JSON.stringify(cfg)}, 'projects', slug, 'sx', 'subagents');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'agent-q9.jsonl'), '{}\\n');
      const root = ACT.transcriptsRoot(c.MAIN_TREE);
      console.log(JSON.stringify({
        events: e.TRANSCRIPTS,
        expected: path.join(${JSON.stringify(cfg)}, 'projects', slug),
        found: t.findTranscript('q9'),
        file: path.join(dir, 'agent-q9.jsonl'),
        agents: [...(e.agentsBySession(['sx']).get('sx'))],
        review: ACT.findTranscript(root, 'q9'),
      }));`;
    const r = child(code, home, { CLAUDE_CONFIG_DIR: cfg });
    expect(r.events).toBe(r.expected);
    expect(r.found).toBe(r.file);
    expect(r.agents).toEqual(['q9']);
    expect(r.review).toBe(r.file);
  });
});

// In this file because receive's check is bound to its project at import, so it needs a child (no new E2E file).
describe('receive names a changed control file (controlFileLines)', () => {
  it('one uncommitted edit, an untracked file and a staged rename are named; a committed change is not', () => {
    const repo = temp();
    copyRepo(repo, { files: { 'CLAUDE.md': 'rules\n', '.claude/settings.json': '{}\n', '.claude/agents/a.md': 'agent a\n' } });
    const data = temp();
    const code = `
      const c = await import(${JSON.stringify(url('cli/merge/receiveChecks.mjs'))});
      const t = await import(${JSON.stringify(url('cli/tracks.mjs'))});
      const { execFileSync } = await import('node:child_process');
      const fs = await import('node:fs');
      const before = t.recordControlFp({}).control_fp;
      const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true });
      const lines = () => c.controlFileLines('A', before)[0] ?? '';
      fs.writeFileSync('CLAUDE.md', 'edited\\n');
      const one = lines();
      g('commit', '-q', '-am', 'edit');
      const committed = lines();
      fs.writeFileSync('.claude/agents/new.md', 'x');
      g('mv', '.claude/agents/a.md', '.claude/agents/b.md');
      console.log(JSON.stringify({ one, committed, more: lines() }));`;
    const env = cleanEnvNoGit({
      QUEUE_ROOT: repo, QUEUE_FOLDER: data, QUEUE_TIME_LOG: path.join(data, 'times.jsonl'), QUEUE_CONFIG: path.join(repo, 'queue.config.json'),
    });
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env, cwd: repo, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout.trim().split('\n').pop() as string);
    expect(out.one).toMatch(/^CONTROL FILES CHANGED A: CLAUDE\.md \(changed\)/);
    expect(out.committed).toBe('');
    for (const f of ['new.md (added)', 'a.md (removed)', 'b.md (added)']) expect(out.more).toContain(`.claude/agents/${f}`);
    expect(out.more).not.toContain('CLAUDE.md (changed)');
  });
});

// HOST-AUDIT-FIX-2: cli/tracks.mjs and the pulse find and read a transcript with the client of the agent's own row, never
// the host's (RAVENSEAT_HOST). In this file because tracks.mjs keeps its paths from its import (own module graph here).
describe('cli/tracks.mjs reads a transcript with its row\'s client', () => {
  const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
  const NOW = Date.now();
  const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();
  const user = (text: string) => ({ type: 'user', timestamp: iso(50), message: { role: 'user', content: text } });
  const answer = (text: string) => ({
    type: 'assistant',
    timestamp: iso(49),
    message: { id: 'm1', model: 'claude-opus-4-5', usage: { input_tokens: 1000, output_tokens: 50 }, content: [{ type: 'text', text }] },
  });
  const row = (agent_id: string, x: object = {}) => ({ time: iso(48), event: 'done', agent_id, agent_type: 'track', track: 'T-1', tokens: { input: 7, output: 7 }, ...x });
  const task = (x: object = {}) => ({ id: 'T-1', status: 'running', started: iso(60), branch: 'queue/T-1', ...x });
  const KEYS = ['RAVENSEAT_HOST', 'QUEUE_TRANSCRIPTS', 'QUEUE_FOLDER', 'QUEUE_TIME_LOG'];
  const saved = KEYS.map((k) => [k, process.env[k]] as const);
  const dir = temp();
  const log = path.join(dir, 'times.jsonl');
  const transcript = (id: string, rows: object[]) => {
    const f = path.join(dir, 'S1', 'subagents', `agent-${id}.jsonl`);
    fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.utimesSync(f, new Date(NOW - 45 * 60_000), new Date(NOW - 45 * 60_000));
  };
  const writeLog = (rows: object[]) => fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let K: any;
  beforeAll(async () => {
    fs.mkdirSync(path.join(dir, 'S1', 'subagents'), { recursive: true });
    Object.assign(process.env, { QUEUE_TRANSCRIPTS: dir, QUEUE_FOLDER: dir, QUEUE_TIME_LOG: log });
    K = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
  });
  beforeEach(() => {
    process.env.RAVENSEAT_HOST = 'codex';
  });
  afterAll(() => {
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });

  it('RAVENSEAT_HOST=codex with a Claude row: taskAgents finds and measures it, and its answer is read', () => {
    transcript('cl1', [user('prompt-T-1.md'), answer('RESULT status=DONE branch=queue/T-1')]);
    transcript('old1', [user('prompt-T-1.md'), answer('legacy')]);
    writeLog([row('old1', { time: iso(49) }), row('cl1', { client: 'claude' })]);
    const agents = K.taskAgents(task());
    expect(agents.map((a: { agent: string; stat: { tokens: { input: number } } | null }) => [a.agent, a.stat?.tokens.input])).toEqual([['old1', 1000], ['cl1', 1000]]);
    expect(K.lastTrackReply(agents)).toBe('RESULT status=DONE branch=queue/T-1');
    const m = K.measureTask(task());
    expect(m.cost.agents.map((a: { source: string }) => a.source)).toEqual(['transcript', 'transcript']);
    expect(m.result?.status).toBe('DONE');
  });

  it('a Codex row under the Claude host has no transcript, never one read as Claude', () => {
    process.env.RAVENSEAT_HOST = 'claude';
    transcript('cx1', [user('prompt-T-1.md'), answer('RESULT status=DONE')]);
    writeLog([row('cx1', { client: 'codex' })]);
    const [a] = K.taskAgents(task());
    expect([a.path, a.text, a.stat]).toEqual([null, null, null]);
    expect(K.lastTrackReply([a])).toBe(null);
  });

  it('a newer Codex round: the older Claude answer is never the reply, whether the Codex row has usage or not', () => {
    transcript('cl3', [user('prompt-T-1.md'), answer('RESULT status=DONE branch=queue/T-1')]);
    const older = row('cl3', { client: 'claude' });
    const newer = row('cx3', { client: 'codex', time: iso(10) });
    writeLog([older, newer]);
    expect(K.lastTrackReply(K.taskAgents(task()))).toBe(null);
    // A launched run's row has no tokens (attempt.js agentRow), so only the attempt says there is a newer round.
    writeLog([older, { ...newer, tokens: undefined }]);
    const attempt = (client: string) => task({ attempts: [{ id: 'a2', client, round: 1, state: 'running', reserved: iso(20) }] });
    for (const client of ['codex', 'antigravity']) expect(K.lastTrackReply(K.taskAgents(attempt(client))), client).toBe(null);
    writeLog([{ ...older, killed: true, time: iso(1) }]);
    expect(K.lastTrackReply(K.taskAgents(attempt('codex')))).toBe(null);
  });

  it('a Claude reviewer\'s report counts under RAVENSEAT_HOST=codex', () => {
    transcript('rv1', [user(`rev-T-1 ${RI.bindingLine({ sha: 'a'.repeat(40), round: 1 })}`), answer('FINDINGS H=0 M=1 L=0')]);
    writeLog([row('rv1', { client: 'claude', agent_type: 'reviewer-gap' })]);
    const o = task({ status: 'review', review_reviewers: ['reviewer-gap'] });
    const [r] = K.reviewReportsFor(o);
    expect(r.report?.counts).toMatchObject({ H: 0, M: 1, L: 0 });
    expect(K.reviewerFindingsLines(o)).toHaveLength(1);
    expect(K.measureTask(o).findings).not.toBe(null);
  });

  it('a killed Claude agent gets its done row under the codex host, a Codex one none', () => {
    const start = (id: string, client: string) => ({ time: iso(48), event: 'start', agent_id: id, agent_type: 'track', track: 'T-1', client });
    transcript('kl1', [user('prompt-T-1.md'), answer('x')]);
    transcript('kl2', [user('prompt-T-1.md'), answer('x')]);
    writeLog([start('kl1', 'claude'), start('kl2', 'codex')]);
    expect(K.recordKilledAgents(task()).map((r: { agent_id: string; tokens: { input: number } }) => [r.agent_id, r.tokens.input])).toEqual([['kl1', 1000]]);
  });

  it('attemptRows and the pulse\'s goneRows label an agent from its transcript by the row\'s client', async () => {
    transcript('cl2', [user('prompt-T-1.md')]);
    transcript('cx2', [user('prompt-T-1.md')]);
    const start = (id: string, client: string) => ({ time: iso(48), event: 'start', agent_id: id, agent_type: 'track', track: id, client });
    writeLog([start('cl2', 'claude'), start('cx2', 'codex')]);
    const tasks = [task({ attempts: [{ id: 'a1', state: 'reserved', reserved: iso(55) }] })];
    const labels = (rows: { track: string }[] | null) => rows?.map((r) => r.track);
    expect(labels(K.attemptRows(tasks))).toEqual(['T-1', 'cx2']);
    const { pulseLog } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    expect(labels(pulseLog({ limits: { silentMin: 20 }, tasks }).goneRows())).toEqual(['T-1', 'cx2']);
  });
});
