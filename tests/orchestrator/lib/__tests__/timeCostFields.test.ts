// TIMELOG-FIELDS-1: a time log row records the agent's effort, compaction window and cache TTL when they are known
// (agent definition, hook input, settings, env, the transcript's cache writes) and leaves them out when not, so
// `ravenseat cost --by-model --split effort` groups by a recorded value. Pure logic plus fs on a temp folder; no process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const T = require('../../../../plugin/scripts/orchestrator/lib/timeCost.js') as any;
const CM = require('../../../../plugin/scripts/orchestrator/lib/costMeasures.js') as any;

const agentFile = (effort: string) => `---\nname: helper\ndescription: x\nmodel: opus\neffort: ${effort}\n---\n\nBody: effort: max\n`;

describe('rowSettings (pure)', () => {
  it('takes the effort from the agent definition first, then the hook input, env and settings', () => {
    expect(T.rowSettings({ agentText: agentFile('medium'), hookEffort: 'high', env: { CLAUDE_EFFORT: 'low' } }).effort).toBe('medium');
    expect(T.rowSettings({ agentText: '---\nname: x\n---\n', hookEffort: 'high' }).effort).toBe('high');
    expect(T.rowSettings({ env: { CLAUDE_EFFORT: 'low' }, settings: [{ effortLevel: 'max' }] }).effort).toBe('low');
    expect(T.rowSettings({ settings: [{}, { effortLevel: 'max' }] }).effort).toBe('max');
  });

  it('records the compaction window and cache TTL when known', () => {
    const r = T.rowSettings({ settings: [{ autoCompactWindow: 300000, subagentPromptCacheTtl: '1h' }] });
    expect(r).toEqual({ compaction_window: 300000, cache_ttl: '1h' });
    // The cache writes the transcript saw beat the setting.
    expect(T.rowSettings({ observedTtl: '5m', settings: [{ subagentPromptCacheTtl: '1h' }] }).cache_ttl).toBe('5m');
    expect(T.rowSettings({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' }, settings: [{ autoCompactWindow: 300000 }] }).compaction_window).toBe(200000);
  });

  it('leaves every field out when nothing is known or a value is not valid', () => {
    expect(T.rowSettings({})).toEqual({});
    expect(T.rowSettings({ hookEffort: 'very much', settings: [{ autoCompactWindow: -1, subagentPromptCacheTtl: '2d' }] })).toEqual({});
  });
});

describe('analyzeTranscript cache_ttl (the row writer asks with outputSplit)', () => {
  const line = (id: string, five: number, hour: number) =>
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-12-16T10:00:00.000Z',
      message: {
        id,
        model: 'claude-opus-5-5',
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: five + hour,
          cache_creation: { ephemeral_5m_input_tokens: five, ephemeral_1h_input_tokens: hour },
        },
      },
    });

  it('says 1h when a turn wrote the 1 h cache, 5m when only the 5 min one, and nothing without writes', () => {
    expect(T.analyzeTranscript([line('a', 0, 50)].join('\n'), { outputSplit: true }).cache_ttl).toBe('1h');
    expect(T.analyzeTranscript([line('a', 50, 0)].join('\n'), { outputSplit: true }).cache_ttl).toBe('5m');
    expect(T.analyzeTranscript([line('a', 0, 0)].join('\n'), { outputSplit: true }).cache_ttl).toBeUndefined();
    expect('cache_ttl' in T.analyzeTranscript([line('a', 0, 50)].join('\n'))).toBe(false);
  });
});

describe('a written row carries the fields, and --split effort groups by them (A1, A2)', () => {
  it('runSettingsFor reads the agent definition and settings of the project', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-fields-'));
    try {
      fs.mkdirSync(path.join(dir, '.claude', 'agents'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude', 'agents', 'helper.md'), agentFile('high'));
      fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ autoCompactWindow: 250000 }));
      const fields = T.runSettingsFor({ agentType: 'helper', root: dir, env: {}, home: dir, observedTtl: '1h' });
      expect(fields).toEqual({ effort: 'high', compaction_window: 250000, cache_ttl: '1h' });
      // The plugin's own agent files: ravenseat:track sets effort medium in its frontmatter.
      expect(T.runSettingsFor({ agentType: 'ravenseat:track', root: dir, env: {}, home: dir }).effort).toBe('medium');
      // An agent nobody defines, no settings, no env: nothing is recorded (never a guess).
      const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-empty-'));
      try {
        expect(T.runSettingsFor({ agentType: 'nobody', root: empty, env: {}, home: empty })).toEqual({});
      } finally {
        fs.rmSync(empty, { recursive: true, force: true });
      }

      // The done row as hook-time.mjs builds it (WIRE: the fields merged after the counts), then split by effort.
      const row = (id: string, type: string) => ({
        schema_v: 1,
        event: 'done',
        agent_id: id,
        agent_type: type,
        track: 'X',
        ...T.runSettingsFor({ agentType: type, root: dir, env: {}, home: dir }),
      });
      const rows = [row('a1', 'helper'), row('a2', 'ravenseat:track')];
      expect(rows[0].effort).toBe('high');
      const queue = {
        tasks: [
          { id: 'X', status: 'done', class: 'K', cost: { usd: 2, agents: [{ agent: 'a1', type: 'helper', usd: 2 }] } },
          { id: 'Y', status: 'done', class: 'K', cost: { usd: 1, agents: [{ agent: 'a2', type: 'track', usd: 1 }] } },
        ],
      };
      const split = CM.splitBy({ queue, rows, isReviewer: () => false, key: 'effort' });
      expect(split.groups.map((g: any) => `${g.value}:${g.tasks}`).sort()).toEqual(['high:1', 'medium:1']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
