// =============================================================
// costLink.test.ts (EFF-0a): every agent the queue starts gets a cost row linked to its task id, and an agent with no
// task is counted as unlinked with a reason, never guessed.
//
// Why: from 01.12 to 06.12, 96 % of the agent cost in the time log had no task id, so a cost per task measured 4 % of
// the work. The chain under test is the real one: the start message the queue's builders write (dispatch.trackMessage
// for fill, start and a resume with a new agent, results.reviewerPrompt for receive's reviewers, queueTriage.
// triageMessage), a transcript that begins with it, hook-time.mjs writing the done row, timeCost.usageEvents and
// taskIdFor, and costMeasures.unknownSources / breakdownLines as `ravenseat cost` shows them.
// Also: the doctor row for the session rows (lib/eventRows.js statusLineCheck, cli/doctor.mjs checkSessionRows).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const C = require('../../../../plugin/scripts/orchestrator/lib/costMeasures');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TR = require('../../../../plugin/scripts/orchestrator/lib/queueTriage');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ER = require('../../../../plugin/scripts/orchestrator/lib/eventRows');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
};

const T0 = Date.parse('2026-12-06T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

/** A transcript: the mission as the first user row, one answer with usage, then optional later user rows. */
function transcript(mission: string, later: string[] = []) {
  const rows = [
    { type: 'user', timestamp: at(0), message: { role: 'user', content: mission } },
    {
      type: 'assistant',
      timestamp: at(1),
      message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 2000 }, content: [] },
    },
    ...later.map((text, i) => ({ type: 'user', timestamp: at(2 + i), message: { role: 'user', content: text } })),
  ];
  return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
}

/** Runs hook-time.mjs for one agent (start, then stop) on its transcript; returns the time log rows. */
function runAgent(dir: string, agentId: string, agentType: string, text: string) {
  const log = path.join(dir, 'times.jsonl');
  const file = path.join(dir, `${agentId}.jsonl`);
  fs.writeFileSync(file, text);
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: dir,
    QUEUE_CONFIG: path.join(dir, 'none.json'),
    QUEUE_TIME_LOG: log,
  };
  delete env.QUEUE_SESSION;
  for (const event of ['SubagentStart', 'SubagentStop'])
    spawnSync(process.execPath, [path.join(ORCH, 'hook-time.mjs')], {
      input: JSON.stringify({ hook_event_name: event, agent_id: agentId, agent_type: agentType, agent_transcript_path: file }),
      encoding: 'utf8',
      env,
      cwd: dir,
    });
  return fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

describe('EFF-0a: an agent the queue starts gets a cost row linked to its task id', () => {
  const ids = new Set(['A-1', 'alpha-2b', 'R-3', 'TR-4']);
  const exists = (id: string) => ids.has(id);
  const cases: [string, string, string, string][] = [
    // [what, agent type, the first message the orchestrator sends, the task]
    ['fill / start (track message)', 'ravenseat:track', L.trackMessage('A-1', 'C:\\s\\q\\prompt-A-1.md'), 'A-1'],
    ['a lowercase id (track message)', 'ravenseat:track', L.trackMessage('alpha-2b', 'C:\\s\\q\\prompt-alpha-2b.md'), 'alpha-2b'],
    ['resume with a new agent (fix round <id>-r<N>)', 'ravenseat:track', L.trackMessage('A-1-r2', 'C:\\s\\q\\prompt-A-1-r2.md'), 'A-1'],
    [
      "receive's reviewer (the content of reviewer-<type>.md)",
      'ravenseat:reviewer',
      L.reviewerPrompt({ o: { id: 'R-3', class: 'D' }, type: 'reviewer', folder: 'C:\\s\\q\\rev-R-3' }),
      'R-3',
    ],
    [
      "receive's reviewer for a lowercase id",
      'ravenseat:reviewer-gap',
      L.reviewerPrompt({ o: { id: 'alpha-2b', class: 'K' }, type: 'reviewer-gap', folder: '/s/q/rev-alpha-2b' }),
      'alpha-2b',
    ],
    ['triage helper', 'ravenseat:triage', TR.triageMessage('TR-4', 'C:\\s\\q\\triage-TR-4.md'), 'TR-4'],
  ];

  for (const [what, type, message, task] of cases)
    it(what, () => {
      const dir = tmp('cost-link-');
      const rows = runAgent(dir, 'agent-x', type, transcript(message));
      const done = rows.find((r) => r.event === 'done');
      expect(done.cost_usd).toBeGreaterThan(0);
      const events = T.usageEvents(rows);
      expect(events).toHaveLength(1);
      expect(T.taskIdFor(events[0].track, exists)).toBe(task);
      // Linked: nothing of it in the unknown share.
      expect(C.unknownSources(events, { exists }).usd).toBe(0);
    });
});

describe('HOST-AUDIT-FIX-1: the Claude hooks through their real entry under RAVENSEAT_HOST=codex', () => {
  it('SubagentStop and SessionEnd keep the track, the cost and the session usage', () => {
    const dir = tmp('rs-host-audit-');
    const file = (name: string, mission: string) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, transcript(mission));
      return f;
    };
    const run = (hook: string, input: object) => {
      const r = spawnSync(process.execPath, [path.join(ORCH, hook)], {
        input: JSON.stringify(input),
        encoding: 'utf8',
        cwd: dir,
        timeout: 60_000,
        env: cleanEnvNoGit({
          QUEUE_FOLDER: dir,
          QUEUE_CONFIG: path.join(dir, 'none.json'),
          QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
          RAVENSEAT_HOST: 'codex',
        }),
      });
      expect(r.status).toBe(0);
      return r.stdout;
    };
    const usage = () => JSON.parse(fs.readFileSync(path.join(dir, 'session-usage.json'), 'utf8')).sessions;

    const agent = file('agent-a1.jsonl', L.trackMessage('A-1', 'C:\\s\\q\\prompt-A-1.md'));
    const parent = file('S1.jsonl', 'hello');
    run('hook-time.mjs', { hook_event_name: 'SubagentStop', session_id: 'S1', transcript_path: parent, agent_id: 'a1', agent_type: 'track', agent_transcript_path: agent });
    const row = JSON.parse(fs.readFileSync(path.join(dir, 'times.jsonl'), 'utf8').trim());
    expect(row).toMatchObject({ event: 'done', client: 'claude', track: 'A-1', modelTurns: 1 });
    expect(row.cost_usd).toBeGreaterThan(0);
    expect(usage().S1).toMatchObject({ file: parent, offset: fs.statSync(parent).size });

    const ended = file('S2.jsonl', 'hello');
    fs.writeFileSync(path.join(dir, 'session-cost.json'), JSON.stringify({ sessions: { S2: { session_id: 'S2', usd: 1.5 } } }));
    run('hook-session-end.mjs', { hook_event_name: 'SessionEnd', session_id: 'S2', transcript_path: ended, reason: 'exit' });
    // The row names the hook's own client, not the host's (KS-S66 reviewer-security#2:L2).
    const end = JSON.parse(fs.readFileSync(path.join(dir, 'times.jsonl'), 'utf8').trim().split('\n').at(-1) as string);
    expect(end).toMatchObject({ event: 'session', session_id: 'S2', usd: 1.5, trigger: 'end', reason: 'exit', client: 'claude' });
    expect(usage().S2).toMatchObject({ file: ended, offset: fs.statSync(ended).size });

    // After a compaction the bound orchestrator gets the owner's last message back from the hook's own transcript.
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ tasks: [], limits: {}, next_migr: 100 }));
    fs.writeFileSync(path.join(dir, 'orchestrator.json'), JSON.stringify({ session: 'S3', session_id: 'S3' }));
    const compacted = file('S3.jsonl', 'hello');
    fs.appendFileSync(compacted, `${JSON.stringify({ type: 'user', timestamp: at(90), message: { role: 'user', content: 'merge it when green' } })}\n`);
    const text = run('hook-after-compact.mjs', { hook_event_name: 'SessionStart', source: 'compact', session_id: 'S3', transcript_path: compacted, cwd: dir });
    expect(text).toContain('merge it when green');
  });
});

describe('EFF-0a: an agent with no task is counted as unlinked with a reason, never guessed', () => {
  const exists = (id: string) => id === 'A-1';

  it('a helper (Explore) with no task id is "no-task-id", and a later message that names a track does not link it', () => {
    const dir = tmp('cost-link-');
    const rows = runAgent(
      dir,
      'helper0123456789',
      'Explore',
      // The orchestrator later sends it a message that says "track A-1": that is no mission, so no guess.
      transcript('Find where the board renders the statistics page.', ['Now also look at what You are track A-1 in the work queue wrote.']),
    );
    const events = T.usageEvents(rows);
    expect(T.taskIdFor(events[0].track, exists)).toBeNull();
    const u = C.unknownSources(events, { exists });
    expect(u.agents).toBe(1);
    expect(u.reasons.map((r: { reason: string }) => r.reason)).toEqual(['no-task-id']);
    expect(u.reasons[0].types[0].type).toBe('Explore');
  });

  it('a track label that is no queue task is "not-a-task" (counted, not matched to a near id)', () => {
    const dir = tmp('cost-link-');
    const rows = runAgent(dir, 'agent-fb2', 'ravenseat:track', transcript(L.trackMessage('A-12', 'C:\\s\\prompt-A-12.md')));
    const events = T.usageEvents(rows);
    expect(events[0].track).toBe('A-12');
    expect(T.taskIdFor(events[0].track, exists)).toBeNull();
    expect(C.unknownSources(events, { exists }).reasons.map((r: { reason: string }) => r.reason)).toEqual(['not-a-task']);
  });

  it('ravenseat cost names the unknown share and its top reasons (costMeasures.breakdownLines)', () => {
    const ev = (o: Record<string, unknown>) => ({ usd: 1, turns: 1, cache_expiry: 0, assumed: false, tokens: {}, time: at(0), ...o });
    const events = [
      ev({ agent: 'aaaa11112222x', track: 'aaaa11112222', type: 'Explore', usd: 3 }),
      ev({ agent: 'b', track: 'A-1', type: 'track', usd: 7 }),
    ];
    const unknown = C.unknownSources(events, { exists });
    const lines = C.breakdownLines(
      C.breakdown({
        merged: { total_usd: 10, parts: { merged: 7, cancelled: 0, open: 0, unattributed: 3 } },
        orchestration: { usd: 0, sessions: 0 },
        unknown,
      }),
      'last 7 days',
    ).join('\n');
    expect(lines).toContain('unknown $3.00 (30 %)');
    expect(lines).toMatch(/unknown: no task id in the mission[^\n]*\$3\.00, 1 agent\(s\): Explore \$3\.00/);
    // Without session rows the line says how to get them.
    expect(lines).toContain('ravenseat setup --settings');
  });
});

describe('trackFromText (EFF-0a additions)', () => {
  it('the reviewer package path and the queue phrases link, ordinary text does not', () => {
    expect(T.trackFromText('Read the review package: C:\\s\\rev-beta-1\\00-package.md first')).toBe('beta-1');
    expect(T.trackFromText('You are the triage helper for track gamma-3 in the work queue (read only)')).toBe('gamma-3');
    expect(T.trackFromText('You are one track in a parallel wave')).toBeNull();
    expect(T.trackFromText('keep track of the work queue')).toBeNull();
  });
});

describe('EFF-0a: session rows need the status line (statusLineCheck)', () => {
  const command = 'node "/p/scripts/orchestrator/statusline.mjs"';

  it('none set: one row with the exact setting and the setup command', () => {
    const r = ER.statusLineCheck(
      [
        { file: '~/.claude/settings.json', statusLine: undefined },
        { file: '.claude/settings.json', statusLine: undefined },
      ],
      { command, cli: 'ravenseat' },
    );
    expect(r.kind).toBe('missing');
    expect(r.message).toContain('no statusLine setting');
    expect(r.fix).toContain('ravenseat setup --settings');
    expect(r.fix).toContain(JSON.stringify({ statusLine: { type: 'command', command, padding: 0 } }));
  });

  it("the queue's status line in any file: nothing; someone else's only: an 'other' row", () => {
    expect(
      ER.statusLineCheck(
        [
          { file: '~/.claude/settings.json', statusLine: { command: 'my-line' } },
          { file: '.claude/settings.local.json', statusLine: { command: 'node "C:\\x\\scripts\\orchestrator\\statusline.mjs"' } },
        ],
        { command },
      ),
    ).toBeNull();
    const other = ER.statusLineCheck([{ file: '~/.claude/settings.json', statusLine: { command: 'my-line' } }], { command });
    expect(other.kind).toBe('other');
    expect(other.message).toContain('~/.claude/settings.json');
  });
});

describe('EFF-0a: doctor names the missing status line in one INFO row and changes no settings', () => {
  /** A temporary project (git repo, data folder, config), as in queueDoctor.test.ts. */
  function project() {
    const root = tmp('doctor-session-');
    const g = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe', env: cleanGitEnv() });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
    g('add', 'README.md');
    g('commit', '-q', '-m', 'start');
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    seedQueue(data, { projects: {} });
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const home = path.join(root, 'claude-home');
    fs.mkdirSync(home);
    const env: Record<string, string | undefined> = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: root,
      RAVENSEAT_CLAUDE_DIR: home,
    };
    delete env.QUEUE_SESSION;
    const doctor = () => {
      const r = spawnSync(process.execPath, [path.join(ORCH, 'queue.mjs'), 'doctor', '--json', '--all'], {
        cwd: root,
        env,
        encoding: 'utf8',
      });
      return JSON.parse(r.stdout).checks as { status: string; name: string; message: string; fix: string | null }[];
    };
    return { root, home, doctor };
  }

  it('no status line anywhere: exactly one INFO row "session rows", and no settings file is written', () => {
    const p = project();
    const rows = p.doctor().filter((c) => c.name === 'session rows');
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('INFO');
    expect(rows[0].fix).toContain('"statusLine"');
    expect(rows[0].fix).toContain('statusline.mjs');
    expect(rows[0].fix).toContain('setup --settings');
    expect(fs.existsSync(path.join(p.root, '.claude'))).toBe(false);
    expect(fs.readdirSync(p.home)).toEqual([]);
  });

  it("with the queue's status line in .claude/settings.local.json: no row, and the file is unchanged", () => {
    const p = project();
    fs.mkdirSync(path.join(p.root, '.claude'));
    const file = path.join(p.root, '.claude', 'settings.local.json');
    const text = JSON.stringify({ statusLine: { type: 'command', command: 'node "/x/scripts/orchestrator/statusline.mjs"' } });
    fs.writeFileSync(file, text);
    expect(p.doctor().filter((c) => c.name === 'session rows')).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });

});
