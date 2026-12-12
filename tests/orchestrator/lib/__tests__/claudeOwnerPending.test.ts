// OWNER-FIRST (owner 11.12): a queue step waits while an owner message has no answer. Locks lib/clients/claude/ownerPending.js and
// the hook's deny on a real payload.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cleanEnv } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(): NodeJS.ProcessEnv {
  return cleanEnv({}, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}
const { ownerPending, isQueueStep, isQueueAgent } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/ownerPending.js');
const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-owner-first.mjs');

const J = (o: object) => JSON.stringify(o);
const owner = (at: string, text: string) => J({ type: 'user', origin: { kind: 'human' }, timestamp: at, message: { role: 'user', content: text } });
const said = (at: string, text: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const tool = (at: string) => J({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
const midTurn = (at: string, text: string) =>
  J({ type: 'attachment', timestamp: at, attachment: { type: 'queued_command', prompt: text, origin: { kind: 'human' }, timestamp: at } });
const notification = (at: string) => J({ type: 'user', origin: { kind: 'task-notification' }, timestamp: at, message: { content: '<task-notification>' } });

describe('ownerPending', () => {
  it('an owner message followed only by tool calls is pending; a text answer clears it', () => {
    const t = [said('2026-12-11T10:00:00Z', 'hi'), owner('2026-12-11T10:01:00Z', 'Stopp'), tool('2026-12-11T10:02:00Z')];
    expect(ownerPending(t.join('\n'))).toMatchObject({ pending: true, text: 'Stopp' });
    expect(ownerPending([...t, said('2026-12-11T10:03:00Z', 'Stopped.')].join('\n')).pending).toBe(false);
  });

  it('a mid-turn message (queued_command, human) counts; a task notification does not', () => {
    const base = [owner('2026-12-11T10:00:00Z', 'go'), said('2026-12-11T10:00:10Z', 'ok')];
    expect(ownerPending([...base, notification('2026-12-11T10:01:00Z')].join('\n')).pending).toBe(false);
    expect(ownerPending([...base, midTurn('2026-12-11T10:01:00Z', 'why no answer?'), tool('2026-12-11T10:02:00Z')].join('\n'))).toMatchObject({
      pending: true,
      text: 'why no answer?',
    });
  });

  it('a queued prompt not yet dequeued is pending (waiting), and clears on dequeue', () => {
    const t = [said('2026-12-11T10:00:00Z', 'ok'), J({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T10:01:00Z', content: 'Stoppet køen.' })];
    const now = Date.parse('2026-12-11T10:05:00Z');
    expect(ownerPending(t.join('\n'), { now })).toMatchObject({ pending: true, waiting: true });
    expect(ownerPending([...t, J({ type: 'queue-operation', operation: 'dequeue', timestamp: '2026-12-11T10:02:00Z' })].join('\n'), { now }).pending).toBe(false);
  });

  it('a queued prompt never dequeued stops holding after 60 min, and a later owner turn takes it', () => {
    const t = [said('2026-12-11T10:00:00Z', 'ok'), J({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-12-11T10:01:00Z', content: 'pulse' })];
    expect(ownerPending(t.join('\n'), { now: Date.parse('2026-12-11T11:02:00Z') }).pending).toBe(false);
    const turned = [...t, owner('2026-12-11T10:03:00Z', 'go on'), said('2026-12-11T10:04:00Z', 'On it.')];
    expect(ownerPending(turned.join('\n'), { now: Date.parse('2026-12-11T10:05:00Z') }).pending).toBe(false);
  });

  it('a cut first line and a compact summary are ignored', () => {
    const t = ['ype":"user","origin":{"kind":"human"}}', J({ type: 'user', origin: { kind: 'human' }, isCompactSummary: true, timestamp: '2026-12-11T11:00:00Z', message: { content: 'summary' } })];
    expect(ownerPending(t.join('\n')).pending).toBe(false);
  });

  it('steps and agents the guard holds back', () => {
    for (const c of ['ravenseat fill --scratchpad x', 'node plugin/scripts/orchestrator/queue.mjs merge A-1', 'ravenseat batch pack --auto', 'ravenseat resume X --reason fix'])
      expect(isQueueStep(c), c).toBeTruthy();
    for (const c of ['ravenseat show', 'ravenseat resolve Q1 --answer y --by owner', 'ravenseat gates --quick', 'git status', 'ravenseat undo'])
      expect(isQueueStep(c), c).toBeNull();
    for (const a of ['ravenseat:track', 'track-d', 'ravenseat:reviewer-gap', 'triage']) expect(isQueueAgent(a), a).toBe(true);
    for (const a of ['ravenseat:researcher', 'Explore', 'general-purpose']) expect(isQueueAgent(a), a).toBe(false);
  });
});

describe('hook-owner-first.mjs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-first-'));
  fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}');
  const tr = path.join(dir, 't.jsonl');
  const run = (payload: object) =>
    spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env: childEnv(), timeout: 30_000 });

  it('denies fill while the owner waits, allows it after an answer, ignores subagents and other commands', () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:00Z', 'Hvorfor svarer du ikke?')].join('\n') + '\n');
    const p = { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'ravenseat fill --scratchpad s' } };
    const r = run(p);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny');
    expect(out.hookSpecificOutput.permissionDecisionReason).toMatch(/OWNER FIRST.*Hvorfor svarer du ikke\?/);
    expect(run({ ...p, agent_id: 'a1' }).stdout).toBe('');
    // OWNER-ACK: another command waits for a receipt, not for the full answer.
    expect(JSON.parse(run({ ...p, tool_input: { command: 'ravenseat show' } }).stdout).hookSpecificOutput.permissionDecisionReason).toMatch(/^OWNER ACK/);
    expect(JSON.parse(run({ ...p, tool_name: 'Agent', tool_input: { subagent_type: 'ravenseat:track' } }).stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    fs.appendFileSync(tr, said('2026-12-11T10:02:00Z', 'Svar: ...') + '\n');
    expect(run(p).stdout).toBe('');
  });

  it('OWNER-ACK: any tool waits for one line of receipt after an owner message; a message still queued does not hold it', () => {
    fs.writeFileSync(tr, [said('2026-12-11T10:00:00Z', 'ok'), owner('2026-12-11T10:01:10Z', 'Ser du dette?')].join('\n') + '\n');
    const read = { cwd: dir, transcript_path: tr, tool_name: 'Read', tool_input: { file_path: 'x' } };
    const out = JSON.parse(run(read).stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe('deny');
    expect(out.permissionDecisionReason).toMatch(/OWNER ACK.*Ser du dette\?.*received/);
    // FR-86: the receipt reaches the transcript only after PreToolUse, so the next call for the same message passes.
    expect(run({ ...read, tool_name: 'Grep' }).stdout).toBe('');
    fs.appendFileSync(tr, said('2026-12-11T10:01:30Z', 'Mottatt, ser på det nå.') + '\n');
    expect(run(read).stdout).toBe('');
    const queued = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), content: 'ny melding' });
    fs.appendFileSync(tr, queued + '\n');
    expect(run(read).stdout).toBe('');
    expect(JSON.parse(run({ ...read, tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } }).stdout).hookSpecificOutput.permissionDecisionReason).toMatch(/^OWNER FIRST/);
  });

  it('fails open on a missing transcript', () => {
    const r = run({ cwd: dir, transcript_path: path.join(dir, 'none.jsonl'), tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});
