// =============================================================
// pollGuard.test.ts: agents that keep checking a running test's output (lib/pollGuard.js, TOKEN-POLL-MEASURE):
//   1. the 13.12 case: 86 grep + 1 tail on one log = 1 episode, 87 checks, 87 requests,
//   2. mixed grep/wc/tail/Read/PowerShell/TaskOutput forms on one target, a changed filter, an unrelated Edit,
//   3. stay out: several or unknown targets, a variable, a write, a command substitution,
//   4. isolation: two agents, parallel calls in one request, a new run of the same file, a finished job,
//   5. the report threshold (series of 3, 4 and 6) and the length buckets,
//   6. sumPolls/pollLines: every agent type (a reviewer, an unknown type), the budget cut, the orchestrator's
//      pulse-check/status/state on their own line, never as agent polling.
// Synthetic rows only (never a raw transcript).
// =============================================================
import { describe, it, expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PG = require('../../../../plugin/scripts/orchestrator/lib/pollGuard');

const T0 = Date.parse('2026-12-13T19:42:00Z');
const LOG = 'C:/Users/u/scratch/ci-green-merge.txt';
let seq = 0;
const at = (ms: number) => new Date(T0 + ms).toISOString();

type Tool = { name: string; input: Record<string, unknown>; id?: string };
/** One assistant request with its tool calls (parallel calls when more than one). */
function req(ms: number, tools: Tool[], opts: { id?: string | null; cacheRead?: number; agentId?: string } = {}) {
  const id = opts.id === undefined ? `msg_${++seq}` : opts.id;
  return {
    type: 'assistant',
    timestamp: at(ms),
    agentId: opts.agentId,
    cwd: 'C:/Users/u/wt',
    message: {
      id,
      model: 'claude-opus-5-5',
      role: 'assistant',
      content: tools.map((t) => ({ type: 'tool_use', id: t.id ?? `toolu_${++seq}`, name: t.name, input: t.input })),
      usage: { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: opts.cacheRead ?? 1000, cache_creation_input_tokens: 0 },
    },
  };
}
const result = (ms: number, toolId: string, text: string, agentId?: string) => ({
  type: 'user',
  timestamp: at(ms),
  agentId,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: text }] },
});
/** A background vitest start writing LOG (or `file`), and its result with the task id. */
function start(ms: number, task: string, { file = LOG, agentId }: { file?: string; agentId?: string } = {}) {
  const toolId = `toolu_start_${task}`;
  return [
    req(ms, [{ id: toolId, name: 'Bash', input: { command: `npx vitest run a.test.ts > "${file}" 2>&1`, run_in_background: true } }], { agentId }),
    result(ms + 100, toolId, `Command running in background with ID: ${task}. Output is being written to: C:\\Users\\u\\Temp\\s1\\tasks\\${task}.output. You will be notified when it completes`, agentId),
  ];
}
const notice = (ms: number, task: string, agentId?: string) => ({
  type: 'attachment',
  timestamp: at(ms),
  agentId,
  attachment: { type: 'queued_command', prompt: `<task-notification>\n<task-id>${task}</task-id>\n<status>completed</status>\n</task-notification>` },
});
const bash = (command: string): Tool => ({ name: 'Bash', input: { command } });
const grep = (pattern: string, file = LOG) => bash(`grep -a -E "${pattern}" "${file}"`);
const mission = { type: 'user', timestamp: at(-1000), message: { role: 'user', content: 'You are track CI-1313-REDTEAM in the work queue' } };

describe('TOKEN-POLL-MEASURE the 13.12 case', () => {
  it('86 grep and 1 tail on one target give 1 episode, 87 checks and 87 requests', () => {
    const rows: object[] = [mission, ...start(0, 'bzi0z762n')];
    // 3 min 43 s from the first to the last check, a changed pattern now and then (no progress).
    for (let i = 0; i < 86; i++) rows.push(req(9000 + i * 2500, [grep(i % 3 ? 'Test Files' : '×|Tests  ')]));
    rows.push(req(9000 + 86 * 2500, [bash(`tail -5 "${LOG}"`)]));
    rows.push(notice(9000 + 86 * 2500 + 1000, 'bzi0z762n'));
    const r = PG.analyzePolls(rows, { type: 'track-d', agent: 'a9' });
    expect(r.episodes).toHaveLength(1);
    expect(r.episodes[0]).toMatchObject({ checks: 87, requests: 87, pollOnlyRequests: 87, mixedRequests: 0, unknownRequests: 0, task: 'bzi0z762n' });
    expect(r.episodes[0].pollOnlyCacheRead).toBe(87_000);
    expect(r.track).toBe('CI-1313-REDTEAM');
    expect(r.lengths['10+']).toBe(1);
  });
});

describe('TOKEN-POLL-MEASURE poll targets', () => {
  const known = (f: string) => f === 'c:/users/u/scratch/ci-green-merge.txt';
  const tgt = (name: string, input: Record<string, unknown>) => PG.pollTarget(name, input, { cwd: 'C:/Users/u/wt', known });

  it('knows grep, tail, wc -l, Get-Content, Select-String, Read, Grep and the client output, not by the last argument', () => {
    const file = { file: 'c:/users/u/scratch/ci-green-merge.txt' };
    expect(tgt('Bash', { command: `grep -c "passed" ${LOG}` })).toEqual(file);
    expect(tgt('Bash', { command: `tail -n 20 "${LOG}" | grep -E "fail|pass"` })).toEqual(file);
    expect(tgt('Bash', { command: `wc -l '${LOG}'` })).toEqual(file);
    expect(tgt('PowerShell', { command: `Get-Content -Path "${LOG.replace(/\//g, '\\')}" -Tail 5` })).toEqual(file);
    expect(tgt('PowerShell', { command: `Select-String -Path ${LOG} -Pattern 'Test Files'` })).toEqual(file);
    expect(tgt('PowerShell', { command: `Get-Content ${LOG} -Tail 5 2>$null` })).toEqual(file);
    expect(tgt('Read', { file_path: 'C:\\Users\\u\\scratch\\ci-green-merge.txt', offset: 10 })).toEqual(file);
    expect(tgt('Grep', { pattern: 'Tests', path: LOG })).toEqual(file);
    expect(tgt('Read', { file_path: 'C:\\Users\\u\\Temp\\s1\\tasks\\bzi0z762n.output' })).toMatchObject({ task: 'bzi0z762n' });
    expect(tgt('TaskOutput', { task_id: 'bzi0z762n' })).toEqual({ task: 'bzi0z762n' });
    expect(tgt('Bash', { command: 'sleep 20 && tail -3 ../scratch/ci-green-merge.txt' })).toEqual(file);
  });

  it('stays out of several or unknown targets, variables, globs, writes and other commands', () => {
    expect(tgt('Bash', { command: `grep x ${LOG} C:/Users/u/scratch/other.txt` })).toBeNull();
    expect(tgt('Bash', { command: 'grep x C:/a/one.txt C:/b/two.txt' })).toBeNull();
    expect(tgt('Bash', { command: 'tail -5 C:/Users/u/scratch/unknown.txt' })).toBeNull();
    expect(tgt('Bash', { command: 'tail -5 $LOGFILE' })).toBeNull();
    expect(tgt('Bash', { command: 'tail -5 C:/Users/u/scratch/*.txt' })).toBeNull();
    expect(tgt('Bash', { command: `tail -5 "$(ls ${LOG})"` })).toBeNull();
    expect(tgt('Bash', { command: `grep x ${LOG} > C:/Users/u/out.txt` })).toBeNull();
    expect(tgt('Bash', { command: `npx vitest run && grep x ${LOG}` })).toBeNull();
    expect(tgt('Edit', { file_path: LOG, old_string: 'a', new_string: 'b' })).toBeNull();
    expect(tgt('Bash', { command: `grep x ${LOG}`, run_in_background: true })).toBeNull();
  });

  it('finds the redirect, tee and Tee-Object files of a background start', () => {
    expect(PG.startFiles(`npx vitest run > "${LOG}" 2>&1`)).toEqual(['c:/users/u/scratch/ci-green-merge.txt']);
    expect(PG.startFiles('npx vitest run 2>&1 | tee -a out/run.log', 'C:/W')).toEqual(['c:/w/out/run.log']);
    expect(PG.startFiles('npx vitest run *> C:\\W\\r.txt | Out-Null')).toEqual(['c:/w/r.txt']);
    expect(PG.startFiles('npx vitest run 2>/dev/null')).toEqual([]);
  });
});

describe('TOKEN-POLL-MEASURE episodes', () => {
  it('mixed forms on one target are one episode; an unrelated Edit does not end it', () => {
    const rows: object[] = [...start(0, 'b1')];
    const forms = [
      grep('Test Files'),
      bash(`wc -l "${LOG}"`),
      { name: 'Read', input: { file_path: LOG } },
      { name: 'PowerShell', input: { command: `Get-Content "${LOG}" -Tail 3` } },
      { name: 'Edit', input: { file_path: 'C:/Users/u/wt/src/a.js', old_string: 'x', new_string: 'y' } },
      bash(`tail -2 ${LOG}`),
      { name: 'TaskOutput', input: { task_id: 'b1' } },
    ];
    forms.forEach((f, i) => rows.push(req(5000 + i * 3000, [f])));
    const r = PG.analyzePolls(rows, { type: 'track' });
    expect(r.episodes).toHaveLength(1);
    expect(r.episodes[0]).toMatchObject({ checks: 6, requests: 6, pollOnlyRequests: 6 });
  });

  it('one call with several unknown targets gives no episode', () => {
    const rows: object[] = [...start(0, 'b2')];
    for (let i = 0; i < 8; i++) rows.push(req(5000 + i * 2000, [bash('grep x C:/a/one.txt C:/b/two.txt')]));
    const r = PG.analyzePolls(rows, {});
    expect(r.episodes).toEqual([]);
    expect(r.checks).toBe(0);
  });

  it('two agents on the same file are two episodes', () => {
    const rows: object[] = [...start(0, 'b3a', { agentId: 'A' }), ...start(500, 'b3b', { agentId: 'B' })];
    for (let i = 0; i < 5; i++) {
      rows.push(req(5000 + i * 2000, [grep('x')], { agentId: 'A' }));
      rows.push(req(5500 + i * 2000, [grep('y')], { agentId: 'B' }));
    }
    const r = PG.analyzePolls(rows, {});
    expect(r.episodes.map((e: { agent: string; checks: number }) => [e.agent, e.checks]).sort()).toEqual([['A', 5], ['B', 5]]);
  });

  it('parallel calls in one request count as one request; a mixed request is not poll-only', () => {
    const rows: object[] = [...start(0, 'b4')];
    rows.push(req(5000, [grep('a'), bash(`tail -1 ${LOG}`)]));
    for (let i = 1; i < 4; i++) rows.push(req(5000 + i * 2000, [grep('b')]));
    rows.push(req(13000, [grep('c'), { name: 'Edit', input: { file_path: 'C:/x.js', old_string: 'a', new_string: 'b' } }], { cacheRead: 5000 }));
    rows.push(req(15000, [grep('d')], { id: null }));
    const r = PG.analyzePolls(rows, {});
    expect(r.episodes).toHaveLength(1);
    expect(r.episodes[0]).toMatchObject({ checks: 7, requests: 6, pollOnlyRequests: 4, mixedRequests: 1, unknownRequests: 1 });
    expect(r.episodes[0].pollOnlyCacheRead).toBe(4000);
  });

  it('a new run of the same file starts a new episode; checks after the notice are not polling', () => {
    const rows: object[] = [...start(0, 'b5')];
    for (let i = 0; i < 5; i++) rows.push(req(5000 + i * 2000, [grep('x')]));
    rows.push(...start(16000, 'b6'));
    for (let i = 0; i < 6; i++) rows.push(req(17000 + i * 2000, [grep('x')]));
    rows.push(notice(30000, 'b6'));
    rows.push(req(31000, [grep('x')]));
    rows.push(req(32000, [{ name: 'TaskOutput', input: { task_id: 'b6' } }]));
    const r = PG.analyzePolls(rows, {});
    expect(r.episodes.map((e: { task: string; checks: number }) => [e.task, e.checks])).toEqual([['b5', 5], ['b6', 6]]);
    expect(r.afterDone).toBe(2);
  });

  it('60 s without a check ends an episode', () => {
    const rows: object[] = [...start(0, 'b7')];
    for (let i = 0; i < 3; i++) rows.push(req(5000 + i * 1000, [grep('x')]));
    for (let i = 0; i < 3; i++) rows.push(req(70000 + i * 1000, [grep('x')]));
    const r = PG.analyzePolls(rows, {});
    expect(r.lengths['3']).toBe(2);
    expect(r.episodes).toEqual([]);
  });

  it('reports a series of 6 whole, not 3 or 4, and buckets every length', () => {
    const series = (task: string, n: number) => {
      const rows: object[] = [...start(0, task)];
      for (let i = 0; i < n; i++) rows.push(req(5000 + i * 4000, [grep('x')]));
      return PG.analyzePolls(rows, {});
    };
    const [three, four, six] = [series('c3', 3), series('c4', 4), series('c6', 6)];
    expect(three.episodes).toEqual([]);
    expect(three.lengths['3']).toBe(1);
    expect(four.episodes).toEqual([]);
    expect(four.lengths['4']).toBe(1);
    expect(six.episodes).toHaveLength(1);
    expect(six.episodes[0].checks).toBe(6);
    expect(six.lengths['5-9']).toBe(1);
    // Five checks spread over more than 60 s (gaps under 60 s) stay one episode but are not reported.
    const slow: object[] = [...start(0, 'c5')];
    for (let i = 0; i < 5; i++) slow.push(req(5000 + i * 20000, [grep('x')]));
    expect(PG.analyzePolls(slow, {}).episodes).toEqual([]);
  });
});

describe('TOKEN-POLL-MEASURE window and totals (fix round 2)', () => {
  it('since: a transcript with an old and a new episode gives only the new one', () => {
    const rows: object[] = [...start(0, 'w1')];
    for (let i = 0; i < 6; i++) rows.push(req(5000 + i * 2000, [grep('x')]));
    rows.push(notice(20000, 'w1'));
    rows.push(...start(600_000, 'w2'));
    for (let i = 0; i < 5; i++) rows.push(req(605_000 + i * 2000, [grep('x')]));
    const r = PG.analyzePolls(rows, { since: T0 + 300_000 });
    expect(r.episodes.map((e: { task: string; checks: number }) => [e.task, e.checks])).toEqual([['w2', 5]]);
    expect(r.totals.requests).toBe(5);
  });

  it('a job started before since and checked 5 times after it is one episode', () => {
    const rows: object[] = [...start(0, 'w3')];
    for (let i = 0; i < 5; i++) rows.push(req(120_000 + i * 2000, [grep('x')]));
    const r = PG.analyzePolls(rows, { since: T0 + 60_000 });
    expect(r.episodes).toHaveLength(1);
    expect(r.episodes[0]).toMatchObject({ task: 'w3', checks: 5, requests: 5 });
  });

  it('one request that greps two job logs is in 2 episodes but once in the totals', () => {
    const LOG2 = 'C:/Users/u/scratch/ci-green-redteam.txt';
    const rows: object[] = [...start(0, 'w4'), ...start(500, 'w5', { file: LOG2 })];
    for (let i = 0; i < 5; i++) rows.push(req(5000 + i * 2000, [grep('x'), grep('y', LOG2)], { cacheRead: 1000 }));
    const r = PG.analyzePolls(rows, {});
    expect(r.episodes).toHaveLength(2);
    expect(r.totals).toMatchObject({ requests: 5, pollOnlyRequests: 5, mixedRequests: 0, cacheRead: 5000, pollOnlyCacheRead: 5000 });
    const s = PG.sumPolls([r]);
    expect(s.totals).toMatchObject({ episodes: 2, checks: 10, requests: 5, pollOnlyRequests: 5, cacheRead: 5000, pollOnlyCacheRead: 5000 });
    expect(s.tracks[0].pollOnlyCacheRead).toBe(5000);
  });
});

describe('TOKEN-POLL-MEASURE report', () => {
  const polling = (type: string | null, track: string | null, agent: string) => {
    const rows: object[] = [...start(0, `t${agent}`)];
    for (let i = 0; i < 6; i++) rows.push(req(5000 + i * 2000, [grep('x')]));
    return PG.analyzePolls(rows, { type, track, agent, session: 's1' });
  };

  it('the orchestrator pulse-check, status and state are never agent polling', () => {
    const rows: object[] = [...start(0, 'p1')];
    for (let i = 0; i < 8; i++) rows.push(req(5000 + i * 2000, [bash(i % 3 === 0 ? 'ravenseat pulse-check' : i % 3 === 1 ? 'ravenseat status' : 'node scripts/orchestrator/queue.mjs state --json')]));
    expect(PG.isOrchestratorCheck('Bash', { command: 'ravenseat pulse-check --until 5m' })).toBe(true);
    expect(PG.isOrchestratorCheck('Bash', { command: 'ravenseat --json status' })).toBe(true);
    expect(PG.isOrchestratorCheck('PowerShell', { command: 'node C:/q/scripts/orchestrator/queue.mjs -q state' })).toBe(true);
    expect(PG.pollTarget('Bash', { command: 'ravenseat pulse-check' }, { known: () => true })).toBeNull();
    const main = PG.analyzePolls(rows, { main: true });
    expect(main.episodes).toEqual([]);
    expect(main.checks).toBe(0);
    expect(main.orchestrator).toEqual({ calls: 8, requests: 8 });
    const s = PG.sumPolls([main, polling('track', 'X-1', 'a1')]);
    expect(s.totals.episodes).toBe(1);
    expect(s.totals.checks).toBe(6);
    expect(s.orchestrator).toMatchObject({ calls: 8, requests: 8, agentCalls: 0 });
    expect(s.types.map((x: { type: string }) => x.type)).toEqual(['track']);
    expect(PG.pollLines(s).find((l: string) => l.startsWith('Orchestrator'))).toContain('8 calls in 8 requests');
  });

  it('a ravenseat line with 40 option words and no pulse-check is no orchestrator check, and returns fast', () => {
    // No wall-clock bound (FLAKE-LOAD-2): the test time limit catches a pathological slowdown.
    const command = `ravenseat ${'--a '.repeat(40)}x`;
    expect(PG.isOrchestratorCheck('Bash', { command })).toBe(false);
    expect(PG.pollTarget('Bash', { command }, { known: () => true })).toBeNull();
    expect(PG.isOrchestratorCheck('Bash', { command: `ravenseat ${'--a '.repeat(5000)}status` })).toBe(false); // past the cap
  }, 2000);

  it('lists every agent type, an unknown one as unknown, and says when the budget cut coverage', () => {
    const quiet = PG.analyzePolls([req(0, [bash('ls')])], { type: 'reviewer-sec', agent: 'q' });
    const parts = [polling('track-d', 'CI-1', 'a1'), polling('reviewer', 'CI-1', 'a2'), polling(null, null, 'a3'), polling('new-role', 'Y-2', 'a4'), quiet];
    const s = PG.sumPolls(parts, { scan: { files: 5, bytes: 10_000, skipped: 2 }, mainScan: { files: 1, bytes: 1, skipped: 0 } });
    expect(s.types.map((x: { type: string }) => x.type).sort()).toEqual(['new-role', 'reviewer', 'reviewer-sec', 'track-d', 'unknown']);
    expect(s.types.find((x: { type: string }) => x.type === 'unknown')).toMatchObject({ episodes: 1, checks: 6 });
    expect(s.tracks.map((x: { track: string }) => x.track)).toContain('agent:a3');
    expect(s.budgetCut).toBe(true);
    const text = PG.pollLines(s, { label: 'since 7d' });
    expect(text.join('\n')).toContain('COVERAGE INCOMPLETE');
    expect(text.join('\n')).toContain('unknown 1 ep');
    expect(text.join('\n').length).toBeLessThan(2000);
    const full = PG.sumPolls(parts, { scan: { files: 5, bytes: 1, skipped: 0 } });
    expect(full.budgetCut).toBe(false);
    expect(PG.pollLines(full).join('\n')).not.toContain('COVERAGE INCOMPLETE');
  });

  it('cicd-RV27: lists the top agents (id, type, track) beside the top tracks', () => {
    const parts = [polling('track-d', 'CI-1', 'a1'), polling('reviewer', 'CI-1', 'a2'), polling(null, null, 'a3')];
    const s = PG.sumPolls(parts);
    expect(s.agents.map((x: { agent: string }) => x.agent)).toEqual(['a1', 'a2', 'a3']);
    expect(s.agents[0]).toMatchObject({ type: 'track-d', track: 'CI-1', episodes: 1, checks: 6 });
    expect(s.agents[2]).toMatchObject({ type: 'unknown', track: null });
    const line = PG.pollLines(s).find((l: string) => l.startsWith('Top agents:'));
    expect(line).toContain('a1 (track-d, CI-1) 1 ep 6 checks');
    expect(line).toContain('a3 (unknown) 1 ep 6 checks');
    expect(PG.pollLines(PG.sumPolls([])).some((l: string) => l.startsWith('Top agents:'))).toBe(false);
  });

  it('cicd-RV27: finds an orchestrator check and a background start file past the 2,000-character head, still fast', () => {
    const pad = `echo ${'x'.repeat(2500)}`;
    const t = performance.now();
    expect(PG.isOrchestratorCheck('Bash', { command: `${pad} ; ravenseat pulse-check` })).toBe(true);
    expect(PG.isOrchestratorCheck('Bash', { command: `${pad} && node C:/q/scripts/orchestrator/queue.mjs -q state` })).toBe(true);
    // The word must start a command word: a longer word that ends in it is no check.
    expect(PG.isOrchestratorCheck('Bash', { command: `${pad} ; xravenseat status` })).toBe(false);
    expect(PG.isOrchestratorCheck('Bash', { command: `${pad} ; ravenseat show` })).toBe(false);
    // Many anchor words past the head, none a check: bounded work.
    expect(PG.isOrchestratorCheck('Bash', { command: `${pad} ${'ravenseat x '.repeat(5000)}` })).toBe(false);
    expect(performance.now() - t).toBeLessThan(50);
    const r = PG.startResult(`${'y'.repeat(2500)}\nCommand running in background with ID: b9x. Output is being written to: C:/t/tasks/b9x.output`);
    expect(r).toEqual({ id: 'b9x', file: 'C:/t/tasks/b9x.output' });
  });
});

describe('TOKEN-POLL-HINT pollStep (the hook, one call at a time, injected clock)', () => {
  const CWD = 'C:/Users/u/wt';
  type Call = { name: string; input: Record<string, unknown> };
  /**
   * Calls through pollStep the way hook-track-context.mjs makes them: the stored poll goes through JSON between
   * calls, and each non-null result is one state write.
   */
  function hook(calls: [number, Call][], agentType: string | null = 'track', first: unknown = null) {
    let stored: unknown = first;
    let writes = 0;
    const hints: { i: number; text: string }[] = [];
    calls.forEach(([ms, c], i) => {
      const r = PG.pollStep({ agentType, name: c.name, input: c.input, cwd: CWD, poll: stored, now: T0 + ms });
      if (!r) return;
      stored = JSON.parse(JSON.stringify(r.poll));
      writes++;
      if (r.hint) hints.push({ i, text: r.hint });
    });
    return { hints, writes, stored: stored as Record<string, unknown> };
  }
  const startCall = (file = LOG): Call => ({
    name: 'Bash',
    input: { command: `npx vitest run a.test.ts > "${file}" 2>&1`, run_in_background: true },
  });
  const g = (p: string, file = LOG): Call => ({ name: 'Bash', input: { command: `grep -a -E "${p}" "${file}"` } });
  const edit: Call = { name: 'Edit', input: { file_path: `${CWD}/a.js`, old_string: 'a', new_string: 'b' } };
  /** The incident: a background test with its own redirected log, then checks with a new grep pattern each time. */
  const series = (n: number, step = 5000): [number, Call][] => [
    [0, startCall()],
    ...Array.from({ length: n }, (_, i): [number, Call] => [(i + 1) * step, g(`pattern${i}|FAIL`)]),
  ];

  it('the incident: 4 separate checks with different grep patterns of the redirected log give exactly one hint, at the 4th', () => {
    const r = hook(series(4));
    expect(r.hints).toEqual([
      { i: 4, text: 'Four checks of the same test log in 15 seconds. Wait for the completion notice or continue independent work.' },
    ]);
    expect(r.stored).toMatchObject({ target: `file:${LOG.toLowerCase()}`, count: 4, hinted: true });
  });

  it('a series of 3 gives none; a series of 6 gives one at the 4th, never repeated', () => {
    expect(hook(series(3)).hints).toEqual([]);
    const six = hook(series(6));
    expect(six.hints.map((h) => h.i)).toEqual([4]);
    // Later checks of the episode cost nothing: no write, no text.
    expect(six.writes).toBe(1 + 4);
  });

  it('the window is fixed at 60 s from the first check: a 4th check after it starts a new episode', () => {
    const r = hook([[0, startCall()], [1000, g('a')], [30_000, g('b')], [59_000, g('c')], [62_000, g('d')], [70_000, g('e')]]);
    expect(r.hints).toEqual([]);
    expect(r.stored).toMatchObject({ count: 2, startedAt: T0 + 62_000 });
  });

  it('an unrelated Edit keeps the episode and writes nothing', () => {
    const r = hook([[0, startCall()], [5000, g('a')], [10_000, g('b')], [12_000, edit], [15_000, g('c')], [20_000, g('d')]]);
    expect(r.hints.map((h) => h.i)).toEqual([5]);
    expect(r.writes).toBe(5);
  });

  it('ordinary calls make zero extra writes: the write count is the same with and without them', () => {
    const ordinary: Call[] = [
      edit,
      { name: 'Read', input: { file_path: `${CWD}/src/a.js` } },
      { name: 'Grep', input: { pattern: 'x', path: `${CWD}/src` } },
      { name: 'Glob', input: { pattern: '**/*.ts' } },
      { name: 'Bash', input: { command: 'git status' } },
      { name: 'Bash', input: { command: 'grep -n x src/a.js' } },
      { name: 'Bash', input: { command: 'npm run dev > dev.log 2>&1', run_in_background: true } },
      { name: 'Write', input: { file_path: LOG, content: 'x' } },
    ];
    expect(hook(ordinary.map((c, i): [number, Call] => [i * 3000, c])).writes).toBe(0);
    const plain = series(4);
    const mixed: [number, Call][] = plain.flatMap(([ms, c]) => [[ms, c], ...ordinary.map((o): [number, Call] => [ms + 1, o])]);
    const a = hook(plain);
    const b = hook(mixed);
    expect(b.writes).toBe(a.writes);
    expect(b.hints.length).toBe(1);
  });

  it('parallel calls in one request do not by themselves trigger it', () => {
    const r = hook([[0, startCall()], [5000, g('a')], [5010, g('b')], [5020, g('c')], [5030, g('d')], [5040, g('e')]]);
    expect(r.hints).toEqual([]);
    expect(r.stored).toMatchObject({ count: 1 });
  });

  it('Read, Grep, tail and the client task output count on their target; only the last 2 jobs are remembered', () => {
    const r = hook([
      [0, startCall()],
      [4000, { name: 'Read', input: { file_path: LOG } }],
      [8000, { name: 'Grep', input: { pattern: 'FAIL', path: LOG } }],
      [12_000, { name: 'PowerShell', input: { command: `Get-Content "${LOG}" -Tail 20` } }],
      [16_000, { name: 'Bash', input: { command: `tail -n 5 "${LOG}"` } }],
    ]);
    expect(r.hints.map((h) => h.i)).toEqual([4]);
    const task = hook(
      [1, 2, 3, 4].map((n): [number, Call] => [n * 5000, { name: 'TaskOutput', input: { task_id: 'b1x' } }]),
    );
    expect(task.hints.length).toBe(1);
    const jobs = hook([[0, startCall('C:/t/a.log')], [1, startCall('C:/t/b.log')], [2, startCall('C:/t/c.log')], [5000, g('x', 'C:/t/a.log')]]);
    expect(jobs.stored.jobs).toEqual(['c:/t/b.log', 'c:/t/c.log']);
    expect(jobs.writes).toBe(3); // the forgotten job's log is no check
  });

  it('a broken poll state reads as empty and never throws', () => {
    for (const bad of ['x', 42, [], { count: 'x', jobs: 5, startedAt: 'y', target: 7 }, { jobs: [null, 3, LOG.toLowerCase()] }]) {
      expect(() => hook(series(4), 'track', bad)).not.toThrow();
      expect(PG.pollStep({ agentType: 'track', name: 'Edit', input: {}, poll: bad, now: T0 })).toBeNull();
      expect(hook(series(4), 'track', bad).hints.length).toBe(1);
    }
    expect(PG.cleanPoll(null)).toMatchObject({ target: null, count: 0, hinted: false, jobs: [] });
  });

  it('a reviewer, the orchestrator and other agents never get the hint and never write', () => {
    for (const type of ['reviewer', 'reviewer-security', 'ask', 'researcher', null, '']) {
      const r = hook(series(6), type);
      expect(r.hints).toEqual([]);
      expect(r.writes).toBe(0);
    }
    expect(hook(series(4), 'track-d').hints.length).toBe(1);
  });

  it('isTestCommand knows test runners, test scripts and test files, not other commands', () => {
    for (const c of ['npx vitest run a.test.ts', 'npm test', 'npm run test:unit', 'node scripts/test-changed.mjs --gate', 'ravenseat gates --precheck', 'npm run redteam', 'pytest -q'])
      expect(PG.isTestCommand(c)).toBe(true);
    for (const c of ['npm run dev', 'git log', 'node server.js', 'npm run build'])
      expect(PG.isTestCommand(c)).toBe(false);
  });
});
