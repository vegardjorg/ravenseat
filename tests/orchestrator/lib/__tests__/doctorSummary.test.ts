// =============================================================
// doctorSummary.test.ts: the closing block of `ravenseat doctor` (lib/doctorSummary.js, B7-UPGRADE-SIMPLIFY): only the
// FAIL and WARN rows, FAIL first, each with exactly one next command.
//
// Why: doctor prints 40 or more rows and a fix often names several commands in prose; the owner had to read them all.
// Pure functions, no process.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DS = require('../../../../plugin/scripts/orchestrator/lib/doctorSummary.js');

describe('summaryLines', () => {
  const checks = [
    { status: 'OK', name: 'node', message: 'v22', fix: null },
    { status: 'WARN', name: 'statusLine', message: 'the status line names an old plugin folder', fix: 'run ravenseat setup --upgrade, then restart Claude Code' },
    { status: 'INFO', name: 'plugin', message: 'ravenseat 0.31.0', fix: 'ravenseat update' },
    { status: 'FAIL', name: 'secrets', message: 'a key is tracked by git', fix: 'change the key, then `git rm --cached .env` and commit' },
    { status: 'WARN', name: 'gates', message: 'gates.full is empty', fix: 'set it with ravenseat settings set gates.full "npm test"; or run ravenseat checks' },
  ];

  it('acceptance 4: lists only FAIL and WARN rows, FAIL first, each with one command', () => {
    const lines = DS.summaryLines(checks);
    expect(lines[0]).toBe('');
    expect(lines[1]).toBe('Next steps (3, FAIL and WARN only, one command each):');
    const rows = lines.slice(2);
    expect(rows).toEqual([
      '  FAIL secrets: a key is tracked by git -> git rm --cached .env',
      '  WARN statusLine: the status line names an old plugin folder -> ravenseat setup --upgrade',
      '  WARN gates: gates.full is empty -> ravenseat settings set gates.full "npm test"',
    ]);
    // No OK or INFO row, and exactly one arrow (one command) per row.
    for (const r of rows) {
      expect(r).toMatch(/^ {2}(FAIL|WARN) /);
      expect(r.split(' -> ')).toHaveLength(2);
    }
    expect(lines.join('\n')).not.toMatch(/node|plugin:/);
  });

  it('is empty when nothing is FAIL or WARN, and says a repeated row once', () => {
    expect(DS.summaryLines(checks.filter((c) => c.status === 'OK' || c.status === 'INFO'))).toEqual([]);
    expect(DS.summaryLines([])).toEqual([]);
    expect(DS.summaryLines(null)).toEqual([]);
    const twice = [checks[1], checks[1]];
    expect(DS.summaryLines(twice)).toHaveLength(3);
  });

  it('shortens a long message and names the cli it was given', () => {
    const long = { status: 'WARN', name: 'x', message: 'word '.repeat(40), fix: '' };
    const [, , row] = DS.summaryLines([long], { cli: 'rs' });
    expect(row).toMatch(/^ {2}WARN x: (word ){15}.*\.\.\. -> rs doctor --json \(the x row in full\)$/);
    expect(row.split(' -> ')[0].length).toBeLessThanOrEqual(2 + 'WARN x: '.length + 80);
  });
});

describe('nextCommand', () => {
  const cases: [string, string][] = [
    ['ravenseat setup --upgrade, then restart Claude Code', 'ravenseat setup --upgrade'],
    ['Run `ravenseat doctor --fix` (it only adds lines)', 'ravenseat doctor --fix'],
    ['claude plugin update ravenseat@ravenseat --scope user; then /reload-plugins', 'claude plugin update ravenseat@ravenseat --scope user'],
    ['open a new terminal, or /reload-plugins', '/reload-plugins'],
    ['node "C:/a b/ravenseat.mjs" setup --settings (a vendored copy)', 'node "C:/a b/ravenseat.mjs" setup --settings'],
    ['make sure git is on PATH, then git init', 'git init'],
    ['ravenseat limit maxConcurrent 3 to match the machine', 'ravenseat limit maxConcurrent 3'],
    ['Install Node 20 or newer', 'Install Node 20'],
  ];
  for (const [fix, want] of cases) it(`"${fix}" -> "${want}"`, () => expect(DS.nextCommand(fix)).toBe(want));

  it('a prose fix without a command gives its first clause; no fix points at the row', () => {
    expect(DS.nextCommand('Change the key at the provider. Then remove it from git history.')).toBe('Change the key at the provider');
    expect(DS.nextCommand(null, { name: 'secrets' })).toBe('ravenseat doctor --json (the secrets row in full)');
  });

  it('a vendored cli (a node command line) counts as a command', () => {
    const cli = 'node scripts/orchestrator/ravenseat.mjs';
    expect(DS.nextCommand(`run ${cli} setup --upgrade, then restart`, { cli })).toBe(`${cli} setup --upgrade`);
  });
});

// CTX-DOCTOR-MCP-2: the unused-context row read only the first 1 MB of each transcript and let subagent files fill the
// newest 12, so it called servers in use "unused". One read of a temp folder each; no process.
describe('readContextFacts transcripts (CTX-DOCTOR-MCP-2)', () => {
  let tmp = '';
  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = '';
  });
  const use = (name: string) => `${JSON.stringify({ message: { content: [{ type: 'tool_use', name, input: {} }] } })}\n`;
  const pad = (n: number) => `${JSON.stringify({ type: 'user', message: { content: 'x'.repeat(1000) } })}\n`.repeat(n);
  const setup = () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-doctor-2-'));
    const root = path.join(tmp, 'proj');
    const claudeDir = path.join(tmp, 'claude');
    const tdir = path.join(tmp, 'transcripts');
    for (const d of [root, claudeDir, tdir]) fs.mkdirSync(d, { recursive: true });
    return { root, claudeDir, tdir, transcriptsDir: tdir, userConfigFile: path.join(tmp, '.claude.json') };
  };
  const at = (file: string, text: string, secondsAgo: number) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const t = Date.now() / 1000 - secondsAgo;
    fs.utimesSync(file, t, t);
  };

  it('sees a tool used after the first megabyte of a long transcript', () => {
    const o = setup();
    at(path.join(o.tdir, 's1.jsonl'), `${pad(1500)}${use('mcp__db__q')}`, 10);
    const facts = DS.readContextFacts(o);
    expect(facts.sessions).toBe(1);
    expect(facts.used).toContain('mcp__db__q');
  });

  it('picks and counts main sessions only; subagent files neither push them out nor count as sessions', () => {
    const o = setup();
    at(path.join(o.tdir, 's1.jsonl'), use('mcp__db__q'), 300);
    at(path.join(o.tdir, 's2.jsonl'), use('Read'), 200);
    for (const a of ['a', 'b', 'c']) at(path.join(o.tdir, 's2', 'subagents', `agent-${a}.jsonl`), use(`mcp__gh${a}__x`), 5);
    at(path.join(o.tdir, 's0', 'subagents', 'agent-z.jsonl'), use('mcp__old__x'), 1);
    const facts = DS.readContextFacts({ ...o, maxFiles: 2 });
    expect(facts.sessions).toBe(2);
    expect(facts.used).toEqual(expect.arrayContaining(['mcp__db__q', 'Read', 'mcp__gha__x', 'mcp__ghc__x']));
    // A subagent of a session outside the newest main sessions is not read.
    expect(facts.used).not.toContain('mcp__old__x');
  });

  it('a transcript over the per-file budget gives its head and tail; a zero total budget reads nothing', () => {
    const o = setup();
    const delta = JSON.stringify({ type: 'attachment', attachment: { type: 'mcp_instructions_delta', addedNames: ['db'], addedBlocks: ['y'.repeat(80)] } });
    at(path.join(o.tdir, 's1.jsonl'), `${delta}\n${pad(50)}${use('mcp__db__q')}`, 10);
    const facts = DS.readContextFacts({ ...o, bytes: 4096 });
    expect(facts.sizes).toEqual({ db: 80 });
    expect(facts.used).toContain('mcp__db__q');
    expect(DS.readContextFacts({ ...o, totalBytes: 0 }).sessions).toBe(0);
  });
});

// TEST-CONSOLIDATE-2 (merged in): the doctor and tune line that names enabled MCP servers and
// plugins no recent session used, with their rough token cost (CTX-DOCTOR-MCP-1). Why: every enabled server and plugin
// loads into each session's start context; the owner should see which ones are dead weight.
describe('unused context (CTX-DOCTOR-MCP-1)', () => {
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
});
