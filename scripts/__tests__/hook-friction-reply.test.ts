// hook-friction-reply.test.ts: scripts/hook-friction-reply.mjs on text and a throw-away repo folder (FR-TASK-REPLY-1).
// No process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  blockReason,
  callsKnown,
  hasTaskOrFix,
  hookOutput,
  lastAssistantText,
  namedIds,
} from '../hook-friction-reply.mjs';

const LOG = [
  '# Friction log',
  '| ID | Date | What happened | Cause | Impact | Status |',
  '|---|---|---|---|---|---|',
  '| FR-1 | 05.12 | Fixed row | cause | USER | fixed 41a924a3 (TC-1) |',
  '| FR-2 | 05.12 | Open row | cause | USER | open |',
  '| FR-3 | 05.12 | Known limit row | cause | DEV | known limit |',
  '| FR-4 | 06.12 | Task row | cause | USER | **task CIW-1** |',
  '- FR-125 | 16.12 08:15 | Gate false alarm | Code: proposal |',
].join('\n');

const entry = (type: string, content: unknown) => JSON.stringify({ type, message: { role: type, content } });

describe('lastAssistantText', () => {
  it('reads the text blocks after the last user entry only', () => {
    const jsonl = [
      entry('user', 'question'),
      entry('assistant', [{ type: 'text', text: 'old FR-2 text' }, { type: 'tool_use', id: 't', name: 'Bash', input: {} }]),
      entry('user', [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]),
      entry('assistant', [{ type: 'text', text: 'first part' }]),
      'not json',
      JSON.stringify({ type: 'system', content: 'x' }),
      entry('assistant', [{ type: 'text', text: 'second part' }]),
      '',
    ].join('\n');
    expect(lastAssistantText(jsonl)).toBe('first part\nsecond part');
  });

  it('gives an empty text for an empty or user-last transcript', () => {
    expect(lastAssistantText('')).toBe('');
    expect(lastAssistantText(entry('user', 'hi'))).toBe('');
  });
});

describe('namedIds and callsKnown', () => {
  it('finds whole FR ids once each', () => {
    expect(namedIds('fr-12 and FR-128, again FR-12; not XFR-9 or FR-5xy, FR-7a')).toEqual(['FR-12', 'FR-128', 'FR-7A']);
  });

  it('matches known problem wording, not a known limit', () => {
    expect(callsKnown('this is a known false alarm')).toBe(true);
    expect(callsKnown('a known flaky test')).toBe(true);
    expect(callsKnown('Known gate bug, ignore')).toBe(true);
    expect(callsKnown('a known Windows issue')).toBe(true);
    expect(callsKnown('a known limit, documented')).toBe(false);
    expect(callsKnown('I know the problem')).toBe(false);
  });
});

describe('hasTaskOrFix', () => {
  it('accepts fixed <sha> and task <id> only', () => {
    expect(hasTaskOrFix('fixed 41a924a3 (TC-1)')).toBe(true);
    expect(hasTaskOrFix('**task CIW-1**')).toBe(true);
    expect(hasTaskOrFix('fixed')).toBe(false);
    expect(hasTaskOrFix('known limit')).toBe(false);
    expect(hasTaskOrFix('open')).toBe(false);
  });
});

describe('blockReason', () => {
  it('passes a reply with no FR id and no known wording', () => {
    expect(blockReason('All merged.', LOG, [])).toBe('');
  });

  it('passes rows with a fix or a task', () => {
    expect(blockReason('FR-1 and FR-4 are the known bugs', LOG, [])).toBe('');
  });

  it('blocks an open row, a known-limit row and a missing row', () => {
    expect(blockReason('known false alarm (FR-125)', LOG, [])).toBe('FR-125 has no task or fix: add a queue task or fix it, then answer');
    expect(blockReason('FR-2, FR-3 and FR-999', LOG, [])).toBe('FR-2, FR-3, FR-999 have no task or fix: add a queue task or fix it, then answer');
  });

  it('passes a row a queue task names, as a whole id', () => {
    expect(blockReason('known false alarm (FR-125)', LOG, ['Gate fix\nfix the FR-125 false alarm'])).toBe('');
    expect(blockReason('known false alarm (FR-12)', LOG, ['about FR-125'])).toMatch(/^FR-12 has no task/);
  });

  it('blocks known wording that names no row', () => {
    expect(blockReason('That red is a known flaky test.', LOG, [])).toMatch(/names no FR row/);
  });
});

describe('hookOutput', () => {
  let root: string;
  let transcript: string;

  const write = (rel: string, text: string) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const stdin = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ hook_event_name: 'Stop', transcript_path: transcript, stop_hook_active: false, ...extra });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-reply-'));
    transcript = path.join(root, 'transcript.jsonl');
    fs.writeFileSync(transcript, [entry('user', 'why red?'), entry('assistant', [{ type: 'text', text: 'Known false alarm (FR-125).' }])].join('\n'));
    write('plans/friction-log.md', LOG);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('blocks once with the reason', () => {
    const out = JSON.parse(hookOutput(stdin(), root));
    expect(out).toEqual({ decision: 'block', reason: 'FR-125 has no task or fix: add a queue task or fix it, then answer' });
  });

  it('passes the second stop in the same turn', () => {
    expect(hookOutput(stdin({ stop_hook_active: true }), root)).toBe('');
  });

  it('passes when a queue or archive task names the row', () => {
    write('scripts/.queue/queue-archive.json', JSON.stringify({ tasks: [{ id: 'X-1', title: 'FR-125 gate', mission: '' }] }));
    expect(hookOutput(stdin(), root)).toBe('');
  });

  it('passes when a task in a month file of the archive names the row (ARCHIVE-SHARDS-1)', () => {
    write('scripts/.queue/queue-archive.json', JSON.stringify({ version: 2, layout: 'months' }));
    write('scripts/.queue/queue-archive/2026-12.json', JSON.stringify({ version: 1, tasks: [{ id: 'X-1', title: 'FR-125 gate', mission: '' }] }));
    expect(hookOutput(stdin(), root)).toBe('');
  });

  it('passes with a missing log, transcript or bad stdin', () => {
    expect(hookOutput(stdin({ transcript_path: path.join(root, 'none.jsonl') }), root)).toBe('');
    expect(hookOutput(stdin({ transcript_path: undefined }), root)).toBe('');
    expect(hookOutput('not json', root)).toBe('');
    fs.rmSync(path.join(root, 'plans'), { recursive: true, force: true });
    expect(hookOutput(stdin(), root)).toBe('');
  });

  it('tolerates a broken queue file', () => {
    write('scripts/.queue/queue.json', '{broken');
    expect(JSON.parse(hookOutput(stdin(), root)).decision).toBe('block');
  });
});
