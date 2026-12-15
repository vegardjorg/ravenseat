// =============================================================
// triageImport.test.ts: the triage verdict read from the logged agent message (TOKEN-12, lib/triageImport.js, the
// request tag in lib/queueTriage.js triageMessage, entries.js agentId and agentTypeOf). Pure: no process, no files.
//
// The rule locked here: compare mode says what recordVerdict would record for a clear ready, with the JUDGED sha from
// the logged start message (never the current HEAD); an old reply (moved base, edited mission) asks for re-triage;
// anything unclear (role, agent id, task id, tag, verdict, plan part) stays manual; nothing is written.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const TI = require('../../../../plugin/scripts/orchestrator/lib/triageImport.js');
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js');
const E = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/entries.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const SHA = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);
const ADDED = '2026-12-10T10:00:00.000Z';
const VERSION = Date.parse(ADDED);
const AGENT = 'abc123';

const queueOf = (extra: Record<string, unknown> = {}) => ({
  tasks: [{ id: 'TK-1', title: 'Task TK-1', class: 'K', status: 'waiting', mission: 'Do it.', added_at: ADDED, ...extra }],
});

const user = (text: string, agentId = AGENT) => ({ type: 'user', agentId, timestamp: '2026-12-15T10:00:00.000Z', message: { role: 'user', content: text } });
const handback = (text: string, agentId = AGENT, at = '2026-12-15T10:05:00.000Z') => ({
  type: 'assistant',
  agentId,
  timestamp: at,
  message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'SubagentHandback', input: { message: text } }] },
});
const start = (id = 'TK-1', judged: Record<string, unknown> | null = { head: SHA, mission: VERSION }) =>
  user(T.triageMessage(id, 'C:\\s\\triage-TK-1.md', { judged }));

const run = (over: Record<string, unknown> = {}) => {
  return TI.compare({
    queue: queueOf(),
    id: 'TK-1',
    agentId: AGENT,
    role: 'triage',
    rows: [start(), handback('TRIAGE ready\nThe files are where the mission says.')],
    entries: E,
    head: SHA,
    missionVersion: VERSION,
    now: '2026-12-15T11:00:00.000Z',
    ...over,
  });
};

describe('the request tag (TOKEN-12)', () => {
  it('round trips the task, the full base sha and the mission version; incomplete data gives no tag', () => {
    const tag = TI.requestTag('TK-1', { head: SHA, mission: VERSION });
    expect(tag).toBe(`[triage-request task=TK-1 base=${SHA} mission=${VERSION}]`);
    expect(TI.parseRequest(`text ${tag} more`)).toEqual({ task: 'TK-1', base: SHA, mission: VERSION });
    expect(TI.requestTag('TK-1', { head: null, mission: VERSION })).toBeNull();
    expect(TI.requestTag('TK-1', { head: SHA, mission: null })).toBeNull();
    expect(TI.parseRequest('no tag here')).toBeNull();
  });

  it('triageMessage carries the tag only when judged is given (the message is otherwise as before)', () => {
    expect(T.triageMessage('TK-1', 'p.md')).toMatch(/at most approx\. 800 characters\.$/);
    expect(T.triageMessage('TK-1', 'p.md', { judged: { head: SHA, mission: VERSION } })).toMatch(
      new RegExp(`characters\\. \\[triage-request task=TK-1 base=${SHA} mission=${VERSION}\\]$`),
    );
    expect(T.triageStep({ id: 'TK-1', plan: false }, 'p.md', { judged: { head: SHA, mission: VERSION } }).agent.message).toContain(`base=${SHA}`);
  });

  it('missionVersion is the triage rule\'s last content edit, and a mission file edit moves it', () => {
    const q = queueOf();
    expect(TI.missionVersion(q.tasks[0], q)).toBe(VERSION);
    expect(TI.missionVersion(q.tasks[0], q, { missionMtimeMs: VERSION + 1234.5 })).toBe(VERSION + 1234);
  });
});

describe('parseVerdict: only the first line verdict and the PLANREVIEW word are read', () => {
  it('reads the TRIAGE line with backticks or a note after it, and the PLANREVIEW word', () => {
    expect(TI.parseVerdict('`TRIAGE ready`')).toEqual({ verdict: 'ready', plan: null, note: '' });
    expect(TI.parseVerdict('TRIAGE ready: fits.\nsrc/a.js:3 is there.\nPLANREVIEW ok\nFILES: src/a.js')).toEqual({
      verdict: 'ready',
      plan: 'ok',
      note: 'fits. src/a.js:3 is there.',
    });
  });

  it('gives null for text before the verdict, two verdicts or none; more PLANREVIEW lines are "many"', () => {
    expect(TI.parseVerdict('Here is my answer: TRIAGE ready')).toBeNull();
    expect(TI.parseVerdict('TRIAGE ready\nTRIAGE done')).toBeNull();
    expect(TI.parseVerdict('TRIAGE readyish')).toBeNull();
    expect(TI.parseVerdict('')).toBeNull();
    expect(TI.parseVerdict('TRIAGE ready\nPLANREVIEW ok\nPLANREVIEW ask').plan).toBe('many');
  });
});

describe('compare (acceptance 1): a clear ready prints what recordVerdict would record and the judged sha', () => {
  it('import: the record has the judged sha as head, and the queue is not touched', () => {
    const queue = queueOf();
    const before = JSON.stringify(queue);
    const r = run({ queue });
    expect(r.outcome).toBe('import');
    expect(r.judged).toEqual({ base: SHA, mission: VERSION });
    expect(r.record).toMatchObject({ verdict: 'ready', head: SHA, by: `triage:${AGENT}`, note: 'The files are where the mission says.' });
    expect(JSON.stringify(queue)).toBe(before);
    const lines = TI.compareLines(r, { id: 'TK-1', agentId: AGENT, cli: 'ravenseat' }).join('\n');
    expect(lines).toContain(`TRIAGE-COMPARE TK-1: import: would record ready (judged base ${SHA}`);
    expect(lines).toContain(`head=${SHA}`);
    expect(lines).toContain('Compare only: nothing was written');
    expect(lines).toContain('ravenseat triage TK-1 --verdict ready --note');
  });

  it('the last assistant text counts when there is no handback; a PLANREVIEW ok on a task without a plan review is fine', () => {
    const text = { type: 'assistant', agentId: AGENT, timestamp: '2026-12-15T10:05:00.000Z', message: { content: [{ type: 'text', text: 'TRIAGE ready\nPLANREVIEW ok' }] } };
    expect(run({ rows: [start(), text] }).outcome).toBe('import');
  });
});

describe('compare (acceptance 2): an old reply on a moved base asks for re-triage', () => {
  it('a moved base: retriage, no record, and the lines say the reply never gets the current head', () => {
    const r = run({ head: MOVED });
    expect(r.outcome).toBe('retriage');
    expect(r.record).toBeNull();
    expect(r.judged.base).toBe(SHA);
    expect(r.reasons[0]).toMatch(/judged on base aaaaaaaaaaaa, the base is now bbbbbbbbbbbb/);
    const lines = TI.compareLines(r, { id: 'TK-1', agentId: AGENT, cli: 'ravenseat' }).join('\n');
    expect(lines).toContain(`judged base ${SHA}`);
    expect(lines).toContain('ravenseat triage TK-1 --prompt --scratchpad <folder>');
  });

  it('an edited mission and an unknown head are stale too, whatever the verdict says', () => {
    expect(run({ missionVersion: VERSION + 60_000 }).outcome).toBe('retriage');
    expect(run({ head: '' }).outcome).toBe('retriage');
    expect(run({ head: SHA.slice(0, 12) }).outcome).toBe('retriage');
    expect(run({ head: MOVED, rows: [start(), handback('TRIAGE done\nsrc/a.js:1')] }).outcome).toBe('retriage');
  });
});

describe('compare: anything unclear stays manual (acceptance 3: the manual record is the fallback)', () => {
  it('role, agent id, task id and the tag are checked', () => {
    expect(run({ role: 'reviewer' }).reasons[0]).toMatch(/role is reviewer/);
    expect(run({ role: null }).reasons[0]).toMatch(/role is unknown/);
    expect(run({ rows: [start(), handback('TRIAGE ready', 'other9')] }).reasons[0]).toMatch(/another agent \(other9\)/);
    expect(run({ rows: [start('TK-2'), handback('TRIAGE ready')] }).reasons[0]).toMatch(/not the triage message for TK-1/);
    expect(run({ rows: [start('TK-1', null), handback('TRIAGE ready')] }).reasons[0]).toMatch(/no request tag/);
    expect(run({ rows: [start()] }).reasons[0]).toMatch(/no answer logged yet/);
    expect(run({ id: 'NOPE' }).reasons[0]).toMatch(/unknown task NOPE/);
    for (const r of [run({ role: 'reviewer' }), run({ rows: [start()] })]) expect(r.outcome).toBe('manual');
  });

  it('done, stale and adjust keep the owner flow; a plan deviation or a missing plan part is manual', () => {
    for (const v of ['done', 'stale', 'adjust']) {
      const r = run({ rows: [start(), handback(`TRIAGE ${v}\nsrc/a.js:1 does it`)] });
      expect(r.outcome).toBe('manual');
      expect(r.reasons[0]).toMatch(new RegExp(`verdict ${v} keeps the owner flow`));
      expect(TI.compareLines(r, { id: 'TK-1', cli: 'ravenseat' }).join('\n')).toContain('Record by hand: ravenseat triage TK-1 --verdict <ready|done|stale|adjust>');
    }
    expect(run({ rows: [start(), handback('TRIAGE ready\nPLANREVIEW notes\n- src/a.js:3')] }).reasons[0]).toMatch(/plan deviation: PLANREVIEW notes/);
    expect(run({ planNeeded: true }).reasons[0]).toMatch(/plan review is due/);
    expect(run({ rows: [start(), handback('Sure. TRIAGE ready')] }).reasons[0]).toMatch(/not exactly one TRIAGE verdict/);
  });

  it('recordVerdict refusing (a task that is not waiting) is manual, never an import', () => {
    const r = run({ queue: queueOf({ status: 'active' }) });
    expect(r.outcome).toBe('manual');
    expect(r.reasons[0]).toMatch(/recordVerdict would refuse: TK-1 has status active/);
  });

  it('a verdict recorded after the answer is acknowledged once: recorded, nothing to do', () => {
    const r = run({ queue: queueOf({ triage: { verdict: 'ready', at: '2026-12-15T10:30:00.000Z' } }) });
    expect(r.outcome).toBe('recorded');
  });

  it('the manual record itself is unchanged: recordVerdict with the head it is given', () => {
    const q = queueOf();
    const s = T.recordVerdict(q, 'TK-1', { verdict: 'ready', head: MOVED, now: '2026-12-15T11:00:00.000Z' });
    expect(s.error).toBeNull();
    expect(q.tasks[0]).toMatchObject({ triage: { verdict: 'ready', head: MOVED } });
  });
});

describe('entries.js (TOKEN-12): agentId on a row and the role in the meta file', () => {
  it('reads agentId and the bare agent type', () => {
    expect(E.entry({ type: 'user', agentId: 'x1', message: { content: 'hi' } }).agentId).toBe('x1');
    expect(E.entry({ type: 'user', message: { content: 'hi' } }).agentId).toBeNull();
    expect(E.agentTypeOf({ agentType: 'ravenseat:triage' })).toBe('triage');
    expect(E.agentTypeOf({ agentType: 'Triage' })).toBe('triage');
    expect(E.agentTypeOf({})).toBeNull();
    expect(E.agentTypeOf(null)).toBeNull();
  });
});
