// =============================================================
// hostAuditFix2.test.ts: the board reads each transcript with the client of its own row (HOST-AUDIT-FIX-2), whatever
// RAVENSEAT_HOST says. With the host set to codex a Claude row's transcript is still found and read; a Codex row under
// the Claude host is never read as Claude, even when a file has its agent id. Also the lint rule client-for-host:
// clientFor renamed in a parameter or a nested pattern, and names per scope. No process: the board's git answers come
// from ctx.gitReader. The same rule for cli/tracks.mjs is in claudeFolder.test.ts (it keeps its paths from its import).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach,describe, expect, it } from 'vitest';
import { Linter } from 'eslint';
import { plugin } from '../../../../eslint-rules/client-for-host.mjs';
import { tracksData } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const require = createRequire(import.meta.url);
const C = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');

const MIN = 60_000;
const NOW = Date.now();
const iso = (minAgo: number) => new Date(NOW - minAgo * MIN).toISOString();
const SHA = 'a'.repeat(40);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'haf2-'));
const sub = path.join(dir, 'transcripts', 'S1', 'subagents');
const log = path.join(dir, 'times.jsonl');
const fileOf = (id: string) => path.join(sub, `agent-${id}.jsonl`);
const user = (text: string) => ({ type: 'user', timestamp: iso(50), message: { role: 'user', content: text } });
const answer = (text: string) => ({
  type: 'assistant',
  timestamp: iso(49),
  message: { id: 'm1', model: 'claude-opus-4-5', usage: { input_tokens: 1000, output_tokens: 50 }, content: [{ type: 'text', text }] },
});
const todo = (n: number) => ({
  type: 'assistant',
  timestamp: iso(5 - n),
  message: { id: `t${n}`, model: 'claude-opus-4-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: `u${n}`, name: 'TodoWrite', input: {} }] },
});
const transcript = (id: string, rows: object[], minAgo = 45) => {
  fs.writeFileSync(fileOf(id), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.utimesSync(fileOf(id), new Date(NOW - minAgo * MIN), new Date(NOW - minAgo * MIN));
};
const row = (agent_id: string, x: object = {}) => ({ time: iso(48), event: 'done', agent_id, agent_type: 'track', track: 'T-1', tokens: { input: 7, output: 7 }, ...x });
const writeLog = (rows: object[]) => fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const task = (x: object = {}) => ({ id: 'T-1', status: 'running', started: iso(60), branch: 'queue/T-1', ...x });

/* eslint-disable @typescript-eslint/no-explicit-any */
// The readers ask process.env at each call, so it is set here and put back after each test.
const SAVED = { RAVENSEAT_HOST: process.env.RAVENSEAT_HOST, QUEUE_TRANSCRIPTS: process.env.QUEUE_TRANSCRIPTS };
const setEnv = (k: keyof typeof SAVED, v: string | undefined) => {
  if (v === undefined) delete process.env[k];
  else process.env[k] = v;
};
beforeAll(() => fs.mkdirSync(sub, { recursive: true }));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => {
  setEnv('QUEUE_TRANSCRIPTS', path.join(dir, 'transcripts'));
  setEnv('RAVENSEAT_HOST', 'codex');
});
afterEach(() => {
  for (const k of Object.keys(SAVED) as (keyof typeof SAVED)[]) setEnv(k, SAVED[k]);
});

const board = (): any =>
  tracksData({
    CONFIG: {},
    MAIN_TREE: dir,
    BASE: 'main',
    REMOTE: 'origin',
    REAL: { GIT_ROOT: dir },
    TIME_LOG: log,
    FOLDER: dir,
    demoOn: false,
    gitReader: (args: string[]) => (args[0] === 'worktree' ? `worktree ${path.join(dir, 'gone')}\nbranch refs/heads/queue/T-1\n` : null),
  } as any);
/* eslint-enable @typescript-eslint/no-explicit-any */

describe('clientsByAgent: the client each agent\'s rows name', () => {
  it('keeps a named client over a row without one, and null for a legacy agent', () => {
    const m = C.clientsByAgent([{ agent_id: 'a', client: 'codex' }, { agent_id: 'a' }, { agent_id: 'b' }, { event: 'x' }, null]);
    expect([...m]).toEqual([['a', { client: 'codex' }], ['b', { client: null }]]);
    expect([...C.clientsByAgent(null)]).toEqual([]);
  });
});

describe('the board finds a result in the temp work root (SCRATCH-OUT-TEMP)', () => {
  const SCR = require('../../../../plugin/scripts/orchestrator/lib/scratchRoots.js');
  const KEYS = ['TEMP', 'TMP', 'TMPDIR'] as const;
  const saved = KEYS.map((k) => process.env[k]);
  afterEach(() => KEYS.forEach((k, i) => {
    if (saved[i] === undefined) delete process.env[k];
    else process.env[k] = saved[i];
  }));

  it('a silent track in the default scratchpad with its result still only in temp is not called silent', () => {
    for (const k of KEYS) process.env[k] = dir;
    writeLog([]);
    const queue = { limits: { silentMin: 20 }, tasks: [task({ scratchpad: SCR.defaultScratch(dir) })] };
    expect(board().silentNow(queue).map((x: { id: string }) => x.id)).toEqual(['T-1']);
    const own = path.join(SCR.tempRunFolder({ gitRoot: dir }), 'T-1');
    fs.mkdirSync(own, { recursive: true });
    const file = path.join(own, 'track-result.md');
    fs.writeFileSync(file, 'RESULT status=DONE\n');
    // Written 40 minutes ago: past the silence limit, so only the result itself can stop the line.
    for (const f of [file, own]) fs.utimesSync(f, new Date(NOW - 40 * MIN), new Date(NOW - 40 * MIN));
    expect(board().silentNow(queue)).toEqual([]);
  });
});

describe('the board reads a transcript with its row\'s client', () => {
  const denied = (id: string) => ({ [id]: { denied: [{ at: iso(1), tool: 'Bash' }], failed: [] } });
  const setClient = (client: string) => {
    transcript('un1', [user('prompt-T-1.md')]);
    writeLog([{ time: iso(48), event: 'start', agent_id: 'un1', agent_type: 'track', track: 'un1', client }]);
    fs.writeFileSync(path.join(dir, 'tool-trouble.json'), JSON.stringify(denied('un1')));
    fs.writeFileSync(path.join(dir, 'approval-waits.json'), JSON.stringify({ un1: { at: iso(10), tool: 'Bash' } }));
  };

  it('tool trouble and approval waits find the task of a Claude agent under the codex host', () => {
    setClient('claude');
    const b = board();
    expect(b.toolTroubleNow({ tasks: [task()] }).map((x: { id: string }) => x.id)).toEqual(['T-1']);
    expect(b.approvalNow({ tasks: [task()] }).map((x: { id: string }) => x.id)).toEqual(['T-1']);
    // Answered: the transcript was written after the prompt.
    fs.utimesSync(fileOf('un1'), new Date(NOW), new Date(NOW));
    expect(b.approvalNow({ tasks: [task()] })).toEqual([]);
  });

  it('the wait of an agent that a later one replaced is not counted (CLIENT-RESTS-1); a reviewer replaces nobody', () => {
    setClient('claude');
    const first = { time: iso(48), event: 'start', agent_id: 'un1', agent_type: 'track', track: 'T-1', client: 'claude' };
    const later = (agent_type: string, track = 'T-1') => ({ ...first, time: iso(5), agent_id: 'un2', agent_type, track });
    const waiting = (...rows: object[]) => {
      writeLog(rows);
      return board().approvalNow({ tasks: [task()] }).map((x: { id: string }) => x.id);
    };
    expect(waiting(first)).toEqual(['T-1']);
    expect(waiting(first, later('ravenseat:reviewer-security'))).toEqual(['T-1']);
    expect(waiting(first, later('track'))).toEqual([]);
    // Its start row lacks the task: the mission at the start of the transcript names it.
    transcript('un2', [user('prompt-T-1.md')], 4);
    expect(waiting(first, later('track', 'un2'))).toEqual([]);
  });

  it('a Codex agent under the Claude host is not tied to a task by a Claude file', () => {
    setEnv('RAVENSEAT_HOST', 'claude');
    setClient('codex');
    expect(board().toolTroubleNow({ tasks: [task()] })).toEqual([]);
    expect(board().approvalNow({ tasks: [task()] })).toEqual([]);
  });

  it('the review progress counts a Claude reviewer under the codex host', () => {
    transcript('rv2', [user(`rev-T-1 ${RI.bindingLine({ sha: SHA, round: 1 })}`), answer('FINDINGS H=0 M=0 L=0')]);
    writeLog([row('rv2', { client: 'claude', agent_type: 'reviewer-gap' })]);
    const o = task({ status: 'review', review_reviewers: ['reviewer-gap'], review_at: iso(55), review_sha: SHA });
    expect(board().reviewsNow({ tasks: [o] })).toMatchObject([{ id: 'T-1', done: 1, total: 1 }]);
  });

  it('silent: a fresh Claude transcript is a sign of life under the codex host, a Codex row\'s file is not', () => {
    transcript('cl3', [user('prompt-T-1.md')], 0);
    writeLog([row('cl3', { client: 'claude' })]);
    const queue = { limits: { silentMin: 20 }, tasks: [task()] };
    expect(board().silentNow(queue)).toEqual([]);
    setEnv('RAVENSEAT_HOST', 'claude');
    writeLog([row('cl3', { client: 'codex' })]);
    expect(board().silentNow(queue).map((x: { id: string }) => x.id)).toEqual(['T-1']);
  });

  it('spinning: a Claude track is measured under the codex host, a Codex row\'s file is not', () => {
    transcript('cl4', [todo(1), todo(2), todo(3), todo(4)], 0);
    writeLog([row('cl4', { client: 'claude' })]);
    const queue = { limits: { spinMin: 15 }, tasks: [task()] };
    expect(board().spinningNow(queue, []).map((x: { id: string }) => x.id)).toEqual(['T-1']);
    setEnv('RAVENSEAT_HOST', 'claude');
    writeLog([row('cl4', { client: 'codex' })]);
    expect(board().spinningNow(queue, [])).toEqual([]);
  });
});

describe('client-for-host sees parameters, nested patterns and scopes', () => {
  const lint = (code: string) =>
    new Linter({ configType: 'flat' })
      .verify(
        code,
        [{ files: ['**/*.js'], plugins: { h: plugin }, languageOptions: { ecmaVersion: 'latest', sourceType: 'module' }, rules: { 'h/no-bare-client-for': 'error' } }] as never,
        { filename: 'plugin/scripts/orchestrator/lib/x.js' },
      )
      .map((m) => m.messageId ?? m.message);

  it.each([
    ['a parameter', 'export function f({ clientFor: cf }) { return cf(); }'],
    ['an arrow parameter with defaults', 'export const f = ({ clientFor: cf = null } = {}) => cf();'],
    ['a nested parameter', 'export function f({ reg: { clientFor: cf } }) { return cf(); }'],
    ['a nested declaration', 'const { reg: { clientFor: cf } } = x; cf();'],
    ['an array pattern', 'const [{ clientFor: cf }] = x; cf();'],
    ['a loop', 'for (const { clientFor: cf } of x) cf();'],
    ['a template key', 'const { [`clientFor`]: cf } = x; cf();'],
    ['an assignment', 'let cf; ({ clientFor: cf } = x); cf();'],
    ['a pattern that takes clientFor apart', 'const { clientFor: { call } } = x; call();'],
  ])('reports a bare call through %s', (_name, code) => {
    expect(lint(code)).toEqual(['bare']);
  });

  it.each([
    ['an id through a parameter', "export function f({ clientFor: cf }) { return cf('codex'); }"],
    ['the same name in another scope', "export function f({ clientFor: cf }) { return cf('codex'); } export function g(cf) { return cf(); }"],
    ['a shadowed name', "const { clientFor: cf } = x; cf('codex'); { const cf = () => 1; cf(); }"],
  ])('accepts %s', (_name, code) => {
    expect(lint(code)).toEqual([]);
  });
});
