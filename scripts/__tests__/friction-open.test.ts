// friction-open.test.ts: scripts/friction-open.mjs on text and a throw-away repo folder (FR-TASK-PULSE-1). No process is started.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  collect,
  formatAge,
  hookOutput,
  isClosedStatus,
  namesId,
  openFrictionLines,
  parseFrictionRows,
  rowTime,
  runsPulseCheck,
  shownMemory,
} from '../friction-open.mjs';

const NOW = new Date(2026, 11, 17, 12, 0);

const LOG = [
  '# Friction log',
  '| ID | Date | What happened | Cause | Impact | Status |',
  '|---|---|---|---|---|---|',
  '| FR-1 | 04.12-05.12 | Fixed row | cause | USER | fixed 41a924a3 (TC-1) |',
  '| FR-2 | 05.12 | Open table row that nobody picked up | cause | USER | open: proposal |',
  '| FR-3 | 05.12 | Known limit row | cause | DEV | known limit for the queue |',
  '| FR-4 | 06.12 | Task row | cause | task CIW-1 |',
  '| FR-5 | 17.12 11:00 | Too new to list | cause | open |',
  '- FR-6 | 16.12 08:15 | Open list row with a long text that goes on and on well past the eighty character cut here | Code: proposal |',
  '- FR-12 | 10.12 | Named by a queue task | proposal |',
  '- FR-128b | 17.12 05:00 | Fresh list row | task JAM-FALSE-1 |',
].join('\n');

describe('parseFrictionRows', () => {
  it('reads table and list rows with the last cell as status, and skips the header', () => {
    const rows = parseFrictionRows(LOG);
    expect(rows.map((r) => r.id)).toEqual(['FR-1', 'FR-2', 'FR-3', 'FR-4', 'FR-5', 'FR-6', 'FR-12', 'FR-128B']);
    expect(rows[1]).toEqual({ id: 'FR-2', date: '05.12', what: 'Open table row that nobody picked up', status: 'open: proposal' });
    expect(rows[3].status).toBe('task CIW-1');
    expect(rows[5].status).toBe('Code: proposal');
  });

  it('keeps escaped pipes in the text and skips a short area cell before the text', () => {
    const [a, b] = parseFrictionRows(
      ['| FR-7 | 05.12 | ran `heavy \\| grep` | cause | USER | open |', '| FR-8 | 10.12 | gates | Every base check runs the full suite | idea | open |'].join('\n'),
    );
    expect(a.what).toBe('ran `heavy \\| grep`');
    expect(a.status).toBe('open');
    expect(b.what).toBe('Every base check runs the full suite');
  });

  it('gives nothing for empty or odd input', () => {
    expect(parseFrictionRows('')).toEqual([]);
    expect(parseFrictionRows(undefined as unknown as string)).toEqual([]);
    expect(parseFrictionRows('| FR-9 |')).toEqual([]);
  });
});

describe('rowTime', () => {
  it('takes the newest date in a range, the end of day without a time, and the time when given', () => {
    expect(rowTime('04.12-05.12', NOW)).toBe(new Date(2026, 11, 5, 23, 59, 59).getTime());
    expect(rowTime('11.12 02:55 and 08:18', NOW)).toBe(new Date(2026, 11, 11, 2, 55).getTime());
    expect(rowTime('05.12.2025', NOW)).toBe(new Date(2025, 11, 5, 23, 59, 59).getTime());
  });

  it('puts a date far in the future into the year before, and gives null without a date', () => {
    expect(rowTime('20.12', new Date(2027, 0, 3))).toBe(new Date(2026, 11, 20, 23, 59, 59).getTime());
    expect(rowTime('orchestrator', NOW)).toBeNull();
    expect(rowTime('40.13', NOW)).toBeNull();
  });
});

describe('isClosedStatus', () => {
  it('closes fixed <sha>, known limit and task <id>', () => {
    expect(isClosedStatus('fixed 41a924a3 (TC-1)')).toBe(true);
    expect(isClosedStatus('Fixed on main 990822a9')).toBe(true);
    expect(isClosedStatus('known limit: expected')).toBe(true);
    expect(isClosedStatus('task SETUP-SYNC-1')).toBe(true);
  });

  it('closes a status of closed or tasks too (OUTPUT-REPEAT-1)', () => {
    expect(isClosedStatus('closed 20.12: not ours')).toBe(true);
    expect(isClosedStatus('tasks A-1, B-2')).toBe(true);
    expect(isClosedStatus('not closed')).toBe(false);
    expect(isClosedStatus('tasks')).toBe(false);
  });

  it('keeps open, fixed without a sha and free text open', () => {
    expect(isClosedStatus('open')).toBe(false);
    expect(isClosedStatus('fixed (practice)')).toBe(false);
    expect(isClosedStatus('Code: the gate retries')).toBe(false);
    expect(isClosedStatus('')).toBe(false);
  });
});

describe('namesId', () => {
  it('matches the whole id only', () => {
    expect(namesId('FR-12', 'fixes FR-12 and more')).toBe(true);
    expect(namesId('FR-12', 'see FR-128')).toBe(false);
    expect(namesId('FR-12', 'XFR-12')).toBe(false);
    expect(namesId('FR-128B', 'from FR-128b')).toBe(true);
  });
});

describe('formatAge', () => {
  it('shows hours under two days, else days', () => {
    expect(formatAge(30 * 3600 * 1000)).toBe('30h');
    expect(formatAge(5 * 24 * 3600 * 1000 + 3600 * 1000)).toBe('5d');
  });
});

describe('openFrictionLines', () => {
  it('lists only old, open rows that no task names, cut to 80 characters', () => {
    const lines = openFrictionLines(LOG, ['Fix it\nmission names FR-12 here'], NOW);
    expect(lines).toEqual([
      'FRICTION NO TASK: FR-2 (11d) Open table row that nobody picked up',
      `FRICTION NO TASK: FR-6 (27h) ${'Open list row with a long text that goes on and on well past the eighty character cut here'.slice(0, 80)}`,
    ]);
  });
});

describe('collect on a repo folder', () => {
  let root: string;
  const put = (rel: string, text: string) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fro-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('is silent when the log is missing', () => {
    expect(collect(root, NOW)).toEqual([]);
  });

  it('reads titles and missions from the queue and the archive', () => {
    put('plans/friction-log.md', LOG);
    put('scripts/.queue/queue.json', JSON.stringify({ tasks: [{ id: 'A', title: 'Close FR-2', mission: 'x' }] }));
    put('scripts/.queue/queue-archive.json', JSON.stringify({ version: 1, tasks: [{ id: 'B', title: 't', mission: 'covers FR-12' }] }));
    expect(collect(root, NOW)).toEqual([expect.stringMatching(/^FRICTION NO TASK: FR-6 \(27h\) /)]);
  });

  it('reads the month files of the archive (ARCHIVE-SHARDS-1)', () => {
    put('plans/friction-log.md', LOG);
    put('scripts/.queue/queue.json', JSON.stringify({ tasks: [{ id: 'A', title: 'Close FR-2', mission: 'x' }] }));
    put('scripts/.queue/queue-archive.json', JSON.stringify({ version: 2, layout: 'months' }));
    put('scripts/.queue/queue-archive/2026-11.json', JSON.stringify({ version: 1, tasks: [{ id: 'B', title: 't', mission: 'covers FR-12' }] }));
    put('scripts/.queue/queue-archive/2026-12.json', JSON.stringify({ version: 1, tasks: [{ id: 'C', title: 'FR-6 too', mission: '' }] }));
    expect(collect(root, NOW)).toEqual([]);
  });

  it('the hook shows the list only when it changed; an older age alone is no change (OUTPUT-REPEAT-1)', () => {
    put('plans/friction-log.md', LOG);
    const pulse = JSON.stringify({ tool_input: { command: 'ravenseat pulse-check' } });
    const line = (id: string, age: string) => `FRICTION NO TASK: ${id} (${age}) text`;
    const show = (...lines: string[]) => {
      const memory = shownMemory(root);
      const out = hookOutput(pulse, () => lines, memory);
      memory.save();
      return out;
    };
    expect(show(line('FR-2', '11d'))).toContain('FR-2');
    expect(show(line('FR-2', '12d'))).toBe('');
    expect(show(line('FR-2', '12d'), line('FR-6', '27h'))).toContain('FR-6');
    expect(show()).toBe('');
    expect(show(line('FR-2', '12d'))).toContain('FR-2');
    // The record cannot be read: shown.
    put('plans/.friction-shown.json', '{ not json');
    expect(show(line('FR-2', '12d'))).toContain('FR-2');
  });

  it('the record is written by save, after the output; a helper agent and another command leave it alone (OUTPUT-REPEAT-1)', () => {
    const record = path.join(root, 'plans', '.friction-shown.json');
    put('plans/friction-log.md', LOG);
    const ask = (input: object) => {
      const memory = shownMemory(root);
      return { out: hookOutput(JSON.stringify(input), () => ['FRICTION NO TASK: FR-2 (11d) x'], memory), save: memory.save };
    };
    const pulse = { tool_input: { command: 'ravenseat pulse-check' } };
    for (const other of [{ ...pulse, agent_id: 'agent-1' }, { tool_input: { command: 'grep -rn pulse-check docs' } }]) {
      const r = ask(other);
      expect(r.out).toBe('');
      r.save();
      expect(fs.existsSync(record)).toBe(false);
    }
    // An answer that was never written is not kept: the next pulse shows the list.
    expect(ask(pulse).out).toContain('FR-2');
    expect(fs.existsSync(record)).toBe(false);
    const again = ask(pulse);
    expect(again.out).toContain('FR-2');
    again.save();
    expect(ask(pulse).out).toBe('');
  });

  it('treats a broken queue file as no tasks and never throws', () => {
    put('plans/friction-log.md', LOG);
    put('scripts/.queue/queue.json', '{ not json');
    expect(collect(root, NOW).map((l) => l.split(' ')[3])).toEqual(['FR-2', 'FR-6', 'FR-12']);
  });
});

describe('runsPulseCheck', () => {
  it('sees a command that runs pulse-check', () => {
    for (const c of [
      'ravenseat pulse-check',
      'ravenseat pulse-check --agent --until 23:00',
      'cd "C:/a b" && ravenseat pulse-check 2>&1 | tail -40',
      'node plugin/scripts/orchestrator/queue.mjs pulse-check',
      'bash -c "ravenseat pulse-check"',
    ])
      expect(runsPulseCheck(c), c).toBe(true);
  });

  it('is false for one that only names it', () => {
    for (const c of [
      'grep -rn "ravenseat pulse-check" docs',
      'echo ravenseat pulse-check',
      'git commit -m "fix: ravenseat pulse-check says it once"',
      'ravenseat help pulse-check',
      'ravenseat pulse-check --help',
      "cat > a.md <<'EOF'\nravenseat pulse-check\nEOF",
      'ravenseat show # not ravenseat pulse-check',
      '',
    ])
      expect(runsPulseCheck(c), c).toBe(false);
  });
});

describe('hookOutput', () => {
  const lines = () => ['FRICTION NO TASK: FR-2 (11d) x'];

  it('adds the lines as context after a pulse-check', () => {
    const out = JSON.parse(hookOutput(JSON.stringify({ tool_input: { command: 'ravenseat pulse-check' } }), lines));
    expect(out.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(out.hookSpecificOutput.additionalContext).toContain('FRICTION NO TASK: FR-2 (11d) x');
  });

  it('says nothing for other commands, no lines or broken input', () => {
    expect(hookOutput(JSON.stringify({ tool_input: { command: 'ravenseat show' } }), lines)).toBe('');
    expect(hookOutput(JSON.stringify({ tool_input: { command: 'ravenseat pulse-check' } }), () => [])).toBe('');
    expect(hookOutput('not json', lines)).toBe('');
  });
});
