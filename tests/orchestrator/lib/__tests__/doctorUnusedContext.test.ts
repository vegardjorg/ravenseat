// =============================================================
// doctorUnusedContext.test.ts: the doctor and tune line that names enabled MCP servers and plugins no recent session
// used, with their rough token cost (lib/doctorSummary.js, CTX-DOCTOR-MCP-1).
//
// Why: every enabled server and plugin loads into each session's start context; the owner should see which ones are
// dead weight. Pure functions plus one read of a temp folder; no process.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DS = require('../../../../plugin/scripts/orchestrator/lib/doctorSummary.js');

const settings = {
  mcpServers: { github: {}, 'my db': {} },
  enabledPlugins: { 'docs@market': true, 'helper@market': true, 'off@market': false, 'ravenseat@ravenseat': true },
};
const sizes = { github: 4000, 'plugin:docs:docs': 2000 };

describe('unusedContextRows', () => {
  it('names the unused servers and plugins with their rough token cost', () => {
    const used = ['Read', 'mcp__plugin_helper_srv__run'];
    const rows = DS.unusedContextRows({ settings, used, sizes, sessions: 3 });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('INFO');
    expect(rows[0].name).toBe('unused-context');
    const m = rows[0].message;
    expect(m).toContain('3 enabled MCP server(s) or plugin(s) not used in the last 3 session(s)');
    expect(m).toContain('MCP server github (about 1,000 tokens)');
    expect(m).toContain('MCP server my db (size not measured)');
    expect(m).toContain('plugin docs@market (about 500 tokens)');
    expect(m).toContain('together about 1,500 tokens');
    expect(m).not.toContain('helper');
    expect(m).not.toContain('off@market');
    expect(m).not.toContain('ravenseat@');
    expect(rows[0].fix).toContain('nothing is changed here');
  });

  it('gives no line when every enabled server and plugin was used', () => {
    const used = ['mcp__github__create_issue', 'mcp__my_db__query', 'docs:search', 'mcp__plugin_helper_srv__run'];
    expect(DS.unusedContextRows({ settings, used, sizes, sessions: 2 })).toEqual([]);
  });

  it('gives no line without a session to judge from', () => {
    expect(DS.unusedContextRows({ settings, used: [], sizes, sessions: 0 })).toEqual([]);
    expect(DS.unusedContextRows(null)).toEqual([]);
  });

  it('leaves out servers listed in disabledMcpjsonServers', () => {
    const out = DS.unusedContext({ settings: { mcpServers: ['a', 'b'], disabledMcpjsonServers: ['b'] }, used: [] });
    expect(out.map((u: { name: string }) => u.name)).toEqual(['a']);
  });
});

describe('contextUsage', () => {
  it('collects tool names, skills, agents, commands and instruction sizes', () => {
    const lines = [
      JSON.stringify({ type: 'attachment', attachment: { type: 'mcp_instructions_delta', addedNames: ['github'], addedBlocks: ['x'.repeat(40)] } }),
      JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'mcp__github__list', input: {} }, { type: 'tool_use', name: 'Skill', input: { skill: 'docs:find' } }] } }),
      JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'helper:review' } }] } }),
      JSON.stringify({ message: { content: '<command-name>/tools:run</command-name>' } }),
      '{"cut by the limit tool_use',
    ];
    const u = DS.contextUsage(lines.join('\n'));
    expect(u.used).toEqual(expect.arrayContaining(['mcp__github__list', 'Skill', 'docs:find', 'Agent', 'helper:review', 'tools:run']));
    expect(u.sizes).toEqual({ github: 40 });
  });
});

describe('readContextFacts', () => {
  let tmp = '';
  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = '';
  });

  it('reads the settings layers and the newest transcripts', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-doctor-'));
    const root = path.join(tmp, 'proj');
    const claudeDir = path.join(tmp, 'claude');
    const tdir = path.join(tmp, 'transcripts');
    for (const d of [path.join(root, '.claude'), claudeDir, tdir]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'docs@m': true, 'helper@m': true } }));
    fs.writeFileSync(path.join(root, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'helper@m': false } }));
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { github: {} } }));
    const userConfigFile = path.join(tmp, '.claude.json');
    fs.writeFileSync(userConfigFile, JSON.stringify({ projects: { [root]: { mcpServers: { db: {} }, disabledMcpjsonServers: ['github'] } } }));
    fs.writeFileSync(path.join(tdir, 's1.jsonl'), `${JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'mcp__db__q', input: {} }] } })}\n`);
    const facts = DS.readContextFacts({ root, claudeDir, userConfigFile, transcriptsDir: tdir });
    expect(facts.sessions).toBe(1);
    expect(facts.used).toContain('mcp__db__q');
    expect(facts.settings.enabledPlugins).toEqual({ 'docs@m': true, 'helper@m': false });
    const rows = DS.unusedContextRows(facts);
    expect(rows).toHaveLength(1);
    expect(rows[0].message).toContain('plugin docs@m');
    expect(rows[0].message).not.toContain('github');
    expect(rows[0].message).not.toContain('MCP server db');
  });
});
