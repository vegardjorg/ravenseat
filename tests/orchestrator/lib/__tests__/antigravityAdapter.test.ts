// =============================================================
// antigravityAdapter.test.ts: the Antigravity adapter (lib/clients/antigravity/, AG-INT-1).
//
// The registered (native) form meets the contract in lib/__tests__/clientContract.test.ts; this file checks the cli
// form against it, then the adapter's own behaviour: native and CLI dispatch, continueLine's quoting, the stream-json
// reducer (a soft-deny with exit 0 is blocked, a result without a status fails, neither completes), the work kinds, the
// tool paths and the setup plan (data only, the shell it names on Windows). SELF-AGY-1: the builder and the helper, through
// lib/reviewerStart.js with a fake client, and that no text holds the session back. Ported from the prototype's
// test/connection.test.cjs (node:test). Offline: no process and no network; files only in a temp folder.
// =============================================================
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const AG = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/index.js');
const WH = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/worktreeHooks.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js');
const events = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/events.js');
const work = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/work.js');
const { targets } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/toolPaths.js');
const { buildHookPlan, buildPluginPlan } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/setupPlan.js');
const turnTools = require('../../../../plugin/scripts/orchestrator/lib/turnTools.js');
const FACTS = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js');
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const FIX = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'antigravity');
const fixture = () => JSON.parse(fs.readFileSync(path.join(FIX, 'descriptor.json'), 'utf8'));
const cwd = path.resolve('/repo/example-worktree');

describe('antigravity adapter: registry and the cli form', () => {
  const cli = AG.forExecution('cli');

  it('the registry gives this adapter for the id; lib/__tests__/clientContract.test.ts runs the contract on it', () => {
    // The contract checks themselves live in clientContract.test.ts only (reviewer L2, AG-INT-1b): no copy here.
    expect(CL.clientIds()).toContain('antigravity');
    expect(CL.clientFor('antigravity').id).toBe(AG.id);
    // The flags check (AGW-2) and what the live round showed (SELF-LIVE-AGY) are done; every other flag waits for a real run.
    const { cliFlagsCheckedAgainstHelp, subagentHookInheritanceVerified, writingWorkerVerified, ...rest } = AG.readiness;
    expect([cliFlagsCheckedAgainstHelp, subagentHookInheritanceVerified, writingWorkerVerified]).toEqual([true, true, true]);
    expect(Object.keys(rest).length).toBeGreaterThan(3);
    expect(Object.values(rest).every((v) => v === false)).toBe(true);
  });

  it('cli (not in the registry): the same interface and capability keys as the registered native form', () => {
    expect(cli.id).toBe(AG.id);
    expect(Object.keys(cli.capabilities).sort()).toEqual(Object.keys(AG.capabilities).sort());
    for (const k of Object.keys(AG)) {
      if (k !== 'continueLine') expect(typeof cli[k], k).toBe(typeof AG[k]);
    }
    const d = fixture();
    const x = cli.dispatch(d);
    expect(cli.fillEntry(d)).toMatchObject(MD.fillRecord(d));
    expect(cli.resumeLine(d)).toContain(d.track_id);
    expect(cli.sameTurnBlock([x])).toHaveLength(1);
  });

  it('continueLine names the agent and carries the message JSON-quoted (native only, review L4)', () => {
    const out = AG.continueLine({ agent: 'agent-x1', message: 'Fix round 1 for A: read brief.md' });
    expect(out).toBe('send_message Recipient="agent-x1" Message="Fix round 1 for A: read brief.md"');
    expect(out).not.toMatch(/\n/);
    // A field cannot add another field or end early: each value reads back as it was given.
    const tricky = AG.continueLine({ agent: 'a b Message=x', message: 'say "hi" Recipient=other \\ done' });
    const m = /^send_message Recipient=("(?:[^"\\]|\\.)*") Message=("(?:[^"\\]|\\.)*")$/.exec(tricky);
    expect(m).not.toBeNull();
    expect(JSON.parse(m![1])).toBe('a b Message=x');
    expect(JSON.parse(m![2])).toBe('say "hi" Recipient=other \\ done');
    expect(() => AG.continueLine({ agent: 'a\nb', message: 'x' })).toThrow(/single-line/);
    expect(() => AG.continueLine({ agent: 'a', message: 'x\u2028y' })).toThrow(/single-line/);
    expect(cli.continueLine).toBeUndefined();
  });

  it('the mission addendum has the same template keys as the default client', () => {
    expect(Object.keys(AG.missionAddendum().template).sort()).toEqual(Object.keys(CL.clientFor().missionAddendum({}).template).sort());
  });

  it('capabilities claim no hook guard, no usage and no sandbox', () => {
    for (const adapter of [AG, cli]) expect(adapter.capabilities).toMatchObject({ hooks: false, usage: false, sandbox: false });
    expect(AG.capabilities.resume).toBe(true);
    expect(cli.capabilities.resume).toBe(false);
    expect(() => AG.forExecution('shell')).toThrow(/native or cli/);
  });

  it('facts carry a source and a date', () => {
    expect(AG.facts.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof AG.facts.docs).toBe('string');
    // AGW-2, AGW-3: CLI_FLAGS were checked against `agy --help` (1.6.1, 2026-12-19); hook events and models still wait.
    expect(AG.facts.checkedAgainstHelp).toBe('agy 1.6.1, 2026-12-19 (CLI_FLAGS only)');
    expect(FACTS.HOOK_RULES).toEqual({ failOpen: true, defaultTimeoutSec: 30, subagentField: 'rootConversationId', compactionEvent: null });
    // SELF-AGY-1: seen in the recorded runs of 27 Dec 2026.
    expect(AG.facts.seenInRuns).toMatch(/^agy 1\.6\.4, 2026-12-27/);
    expect(FACTS.WAKE).toEqual({ timer: true, message: true, finishedCommand: true });
  });

  it('the prompt follows -p and never starts with a dash, so agy cannot read it as a flag', () => {
    const args: string[] = cli.dispatch(fixture()).args;
    expect(args.at(-2)).toBe('-p');
    expect(args.at(-1)).toMatch(/^Ravenseat task /);
  });

  // A change detector, not a check against agy: the help was read by hand (1.6.1, AGW-3). Read it again before an edit here.
  it('the cli flags change only by a deliberate edit (AGW-2, AGW-FIX-1)', () => {
    const { CLI_FLAGS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    expect(CLI_FLAGS).toEqual({
      bin: 'agy',
      prompt: '-p',
      outputFormat: '--output-format',
      streamJson: 'stream-json',
      skipPermissions: '--dangerously-skip-permissions',
      model: '--model',
      agent: '--agent',
      addDir: '--add-dir',
      jsonSchema: '--json-schema',
      mode: '--mode',
      effort: '--effort',
      settings: '--settings',
      pluginValidate: ['plugin', 'validate', '--strict', '--json'],
    });
  });

  it('the help flags the queue does not use are facts only: no dispatch names them (AG-READINESS-SYNC-1)', () => {
    expect(FACTS.CLI_FLAGS_NOT_USED).toEqual(['--print-timeout', '--sandbox']);
    const used = Object.values(FACTS.CLI_FLAGS as Record<string, string | string[]>).flat();
    const args: string[] = cli.dispatch(fixture()).args;
    for (const flag of FACTS.CLI_FLAGS_NOT_USED) {
      expect(used).not.toContain(flag);
      expect(args).not.toContain(flag);
    }
  });

  it('the read-only subagent tools are the eight a hand run saw, none that writes, searches or runs a command (AG-READONLY-TOOLS-1)', () => {
    expect(FACTS.READ_ONLY_SUBAGENT_TOOLS.tools).toEqual([
      'read_file', 'search_web', 'generate_image', 'list_resources', 'read_resource', 'send_message', 'manage_task', 'schedule',
    ]);
    expect(FACTS.READ_ONLY_SUBAGENT_TOOLS.observed).toBe('agy 1.6.0, 2026-12-19 (AGW-3 hand run)');
    for (const name of [...FACTS.TOOLS.write, ...FACTS.TOOLS.shell]) expect(FACTS.READ_ONLY_SUBAGENT_TOOLS.tools).not.toContain(name);
  });

  // The guards key on these groups. agy 1.6.1 and 1.6.4 name their file tools differently, so both sets are here.
  it('TOOLS: the 17 tools of agy 1.6.1 and the file, search and wait tools a run of 1.6.4 named, each in one group', () => {
    const all: string[] = Object.values(FACTS.TOOLS as Record<string, string[]>).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(FACTS.TOOLS).toEqual({
      shell: ['run_command'],
      taskControl: ['manage_task', 'send_command_input'],
      write: ['write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit'],
      read: ['read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name'],
      subagent: ['define_subagent', 'invoke_subagent', 'send_message', 'manage_subagents', 'run_workflow', 'swarm'],
      bookkeeping: ['update_steps'],
      wait: ['schedule', 'ask_question', 'wait', 'wait_5_seconds', 'command_status'],
      other: ['search_web', 'list_resources', 'read_resource'],
    });
    // The mission text names no file tool, since the two versions do not agree on the name.
    expect(JSON.stringify(AG.missionAddendum())).not.toMatch(new RegExp([...FACTS.TOOLS.write, ...FACTS.TOOLS.read].join('|')));
  });
});

describe('antigravity dispatch', () => {
  const d = fixture();

  it('native: roles map to models, workspace modes and write tools', () => {
    const track = AG.dispatch(d);
    expect(track.kind).toBe('antigravity.subagent');
    expect(track.tool).toBe('invoke_subagent');
    expect(track.subagent.Workspace).toBe('share');
    expect(track.requirements.enableWriteTools).toBe(true);
    expect(track.message).toContain(JSON.stringify(d.prompt_file));

    expect(AG.dispatch({ ...d, role: 'track-d', effort: 'high' }).model).toBe('pro');
    const reviewer = AG.dispatch({ ...d, role: 'reviewer-security' });
    expect(reviewer.model).toBe('pro');
    expect(reviewer.subagent.Workspace).toBe('inherit');
    expect(reviewer.requirements.enableWriteTools).toBe(false);
    expect(reviewer.message).toMatch(/read-only role/);
    expect(AG.dispatch({ ...d, role: 'triage' }).model).toBe('flash');
    expect(AG.dispatch({ ...d, model: 'flash_lite' }).model).toBe('flash_lite');
    expect(AG.dispatch({ ...d, model: 'gpt-5' }).model).toBe('inherit');
    expect(() => AG.dispatch({ ...d, workspaceMode: 'everywhere' })).toThrow(/workspaceMode/);
  });

  // AG-READONLY-TOOLS-1: with write tools off a subagent has no search or shell tool, whatever the mission file says.
  const toolNames = (text: string) => [...new Set(text.match(/\b(?:[a-z]+_)+[a-z]+\b/g) ?? [])].filter((n) => Object.values(FACTS.TOOLS as Record<string, string[]>).flat().includes(n));

  it('native, read-only role: the prompt names the tools the child has, and says there is no run_command', () => {
    for (const role of ['reviewer', 'triage', 'ask']) {
      const text: string = AG.dispatch({ ...d, role }).message;
      expect(text, role).toContain(`Your tools here are only ${FACTS.READ_ONLY_SUBAGENT_TOOLS.tools.join(', ')}`);
      expect(text, role).toContain('no search, list or shell tool');
      for (const name of toolNames(text)) expect(FACTS.READ_ONLY_SUBAGENT_TOOLS.tools, `${role}: ${name}`).toContain(name);
    }
  });

  it('native, write-capable child: the prompt and the addendum are unchanged; the cli form has no subagent line', () => {
    for (const role of ['track', 'track-d', 'researcher']) expect(AG.dispatch({ ...d, role }).message, role).not.toContain('Your tools here');
    expect(AG.missionAddendum().template.READING).toContain('`rg` or `git grep` via `run_command`');
    expect(AG.forExecution('cli').dispatch({ ...d, role: 'reviewer' }).message).not.toContain('Your tools here');
  });

  it('cli: full access and stream-json as an argument list, no shell, no sandbox whatever the descriptor says', () => {
    const cli = AG.forExecution('cli');
    for (const sandbox of [undefined, false, true, 'workspace-write']) {
      const x = cli.dispatch({ ...d, sandbox });
      expect(x).toMatchObject({ kind: 'antigravity.cli', command: 'agy', shell: false, cwd: d.worktree });
      expect(x.args).toEqual([
        '--dangerously-skip-permissions', '--add-dir', path.dirname(d.prompt_file), '--output-format', 'stream-json', '-p', x.message,
      ]);
    }
    expect(() => cli.dispatch({ ...d, attempt_id: null })).toThrow(/attempt_id/);
  });

  it('cli: the report folder is added when it is outside the mission folder, and only a model agy can know is named', () => {
    const cli = AG.forExecution('cli');
    const added = (over: object) => cli.dispatch({ ...d, ...over }).args.flatMap((a: string, i: number, all: string[]) => (a === '--add-dir' ? [all[i + 1]] : []));
    const scratch = path.dirname(d.prompt_file);
    expect(added({ report_file: path.join(scratch, 'AG', 'a1', 'track-result.md') })).toEqual([scratch]);
    const other = path.resolve('/kept/AG/a1');
    expect(added({ report_file: path.join(other, 'track-result.md') })).toEqual([scratch, other]);
    const model = (m: string | null) => /--model (\S+)/.exec(cli.dispatch({ ...d, model: m }).args.join(' '))?.[1];
    expect(model('gemini-4-carbon-medium')).toBe('gemini-4-carbon-medium');
    // Claude Code's names (the queue's defaults) and the tiers only invoke_subagent takes.
    for (const m of [null, 'opus', 'claude-opus-5', 'inherit', 'pro', 'flash']) expect(model(m), String(m)).toBeUndefined();
  });

  it('cli refuses a relative worktree or mission file; any form refuses an unsafe id or another client', () => {
    const cli = AG.forExecution('cli');
    expect(() => cli.dispatch({ ...d, worktree: 'relative/path' })).toThrow(/absolute/);
    expect(() => cli.dispatch({ ...d, prompt_file: 'p.md' })).toThrow(/absolute/);
    expect(() => AG.dispatch({ ...d, track_id: '../escape' })).toThrow(/track_id/);
    expect(() => AG.dispatch({ ...d, client: 'claude' })).toThrow(/Antigravity descriptor/);
    expect(() => AG.dispatch({ ...d, worktree: 'a\nb' })).toThrow(/one-line/);
  });

  it('an unknown role throws; only writing roles get write tools and the share workspace (security L1)', () => {
    expect(() => AG.dispatch({ ...d, role: 'helper-x' })).toThrow(/Unknown Antigravity role/);
    expect(() => AG.forExecution('cli').dispatch({ ...d, role: 'owner' })).toThrow(/Unknown Antigravity role/);
    for (const role of ['track', 'track-d', 'researcher']) {
      const x = AG.dispatch({ ...d, role });
      expect(x.requirements.enableWriteTools).toBe(true);
      expect(x.subagent.Workspace).toBe('share');
    }
    expect(AG.dispatch({ ...d, role: 'ask' }).requirements.enableWriteTools).toBe(false);
  });
});

describe('antigravity dispatch on the descriptors the core builds (reviewer M1)', () => {
  // The same option sets cli/run.mjs passes to missionDescriptor() (start :383, fill :698, pick :828, resume :1294).
  const task = { id: 'AG9', class: 'K', branch: 'queue/AG9', migr_block: null };
  const scratch = path.resolve('/scratch');
  const cases: [string, object][] = [
    ['start', { client: 'antigravity', baseSha: null, attemptId: 'a1' }],
    ['fill', { client: 'antigravity', promptFile: path.join(scratch, 'prompt-AG9.md'), baseSha: 'abc', attemptId: 'a1', isNew: true, warning: false }],
    ['pick', { client: 'antigravity', worktree: '.claude/worktrees/queue-AG9', promptFile: '<scratch>/prompt-AG9.md', baseSha: null }],
    ['resume', { client: 'antigravity', trackId: 'AG9-r1', branch: 'queue/AG9', promptFile: path.join(scratch, 'prompt-AG9-r1.md'), baseSha: 'abc', attemptId: 'a2' }],
  ];

  it.each(cases)('%s: dispatch, the lines and the fill entry work, with the worktree pick names', (_name, o) => {
    const desc = MD.missionDescriptor(task, o);
    const x = AG.dispatch(desc);
    expect(x.cwd).toBe('.claude/worktrees/queue-AG9');
    expect(x.report).toMatch(new RegExp(`${desc.track_id}[\\\\/]track-result\\.md$`));
    expect(x.subagent.Workspace).toBe('share');
    expect(AG.startLine(desc)).toContain('agy --dangerously-skip-permissions');
    expect(AG.resumeLine(desc)).toContain(desc.track_id);
    expect(AG.fillEntry(desc)).toMatchObject(MD.fillRecord(desc));
    expect(CL.clientFor().sameTurnBlock).toBeTypeOf('function');
    expect(AG.sameTurnBlock([x])).toHaveLength(1);
  });

  it('fill: the report sits next to the mission file, in <scratch>/<track>/track-result.md', () => {
    const desc = MD.missionDescriptor(task, cases[1][1]);
    expect(AG.dispatch(desc).report).toBe([scratch, 'AG9', 'track-result.md'].join(scratch.includes('\\') ? '\\' : '/'));
    expect(AG.dispatch(desc).message).toContain(JSON.stringify(desc.prompt_file));
  });
});

// AGW-1, SELF-AGY-1: the line pick and resume print is one command with full access, not the raw intent JSON.
describe('antigravity: the printed command (AGW-1)', () => {
  const task = { id: 'AG9', class: 'K', branch: 'queue/AG9', migr_block: null };
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const pick = (over: object = {}) =>
    MD.missionDescriptor(task, { client: 'antigravity', worktree: '.claude/worktrees/queue-AG9', promptFile: '<scratch>/prompt-AG9.md', baseSha: SHA, ...over });

  it('pick and resume print the whole command on one line: full access, the worktree, the mission file and the report', () => {
    const d = pick();
    for (const line of [AG.startLine(d), AG.resumeLine(d), AG.forExecution('cli').startLine(d)]) {
      expect(line).not.toMatch(/dispatch intent|\{"|[\r\n\u2028\u2029]/);
      expect(line).toContain("agy --dangerously-skip-permissions --add-dir '<scratch>' --output-format stream-json -p 'Ravenseat task AG9, track AG9, role track. ");
      expect(line).toContain('in the folder ".claude/worktrees/queue-AG9"');
      expect(line).toContain('started by hand, it has the Ravenseat hooks only when that folder has .agents');
      expect(line).toContain('Read the mission file <scratch>/prompt-AG9.md before working');
      expect(line).toContain('<scratch>/AG9/track-result.md');
      expect(line).toContain('change the files, run the checks and commit on your branch yourself');
      expect(line).not.toMatch(/attempt=|read-only|--sandbox|invoke_subagent/i);
    }
    expect(AG.startLine(d)).toMatch(/^Antigravity, one command \(full access; a run of its own, not an agent of this session\)/);
    expect(AG.resumeLine(d)).toMatch(/^Antigravity takes each round as a new run; start AG9 /);
  });

  it('the prompt is one shell word: no quote, dollar or backtick of its own', () => {
    for (const role of ['track', 'track-d', 'reviewer'])
      expect(AG.forExecution('cli').dispatch({ ...fixture(), role }).message, role).not.toMatch(/['"$`\u2018-\u201F\r\n]/);
  });

  it('carries the attempt and its base, and refuses an attempt id that is not a plain word', () => {
    const line = AG.startLine(pick({ attemptId: 'a2' }));
    expect(line).toContain(`This run is attempt a2 from base ${SHA}: add attempt=a2 to the RESULT line.`);
    expect(AG.startLine(pick({ attemptId: 'a2', baseSha: 'not-a-sha' }))).not.toContain('from base');
    expect(() => AG.startLine(pick({ attemptId: 'a2" x' }))).toThrow(/attempt_id/);
  });

  it('a path no shell quotes the same way gives the argument list instead of a command', () => {
    for (const folder of ["C:\\it's", 'C:\\w "x"']) {
      const line = AG.startLine(pick({ promptFile: `${folder}\\prompt-AG9.md` }));
      const args = JSON.parse(/ agy with the arguments (\[.*\])$/.exec(line)![1]);
      expect(args[2]).toBe(folder);
      expect(args.at(-1)).toContain(`${folder}\\prompt-AG9.md`);
    }
  });

  it('the same-turn block keeps the intent JSON the queue reads back (lib/autonomy.js AGENT_LINE)', () => {
    const x = AG.dispatch(pick());
    expect(AG.sameTurnBlock([x])[0]).toBe(`Antigravity dispatch intent ${JSON.stringify(x)}`);
  });

  it('it takes writing work: add and edit warn about no class', () => {
    const F = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    expect(CL.readOnlyOnly('antigravity')).toBe(false);
    for (const cls of ['K', 'D', 'D+', 'U']) expect(F.clientWarning({ id: 'A', class: cls, client: 'antigravity' }), cls).toBeNull();
  });
});

// SELF-AGY-1: agy started as a command by lib/clientRunner.js (builder) and lib/reviewerStart.js (helper).
describe('antigravity as a builder and a helper (SELF-AGY-1)', () => {
  const RS = require('../../../../plugin/scripts/orchestrator/lib/reviewerStart.js'); // eslint-disable-line @typescript-eslint/no-require-imports
  const temps: string[] = [];
  afterAll(() => temps.forEach((x) => fs.rmSync(x, { recursive: true, force: true, maxRetries: 5 })));
  const folder = () => {
    const x = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-agy-')));
    temps.push(x);
    return x;
  };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('a writing task: agy -p with full access and stream-json for its worktree, no sandbox, and the mission file in the prompt', () => {
    const { client: _client, ...p } = { ...fixture(), model: 'opus', effort: 'high' };
    const { args, input } = AG.builder.command(p);
    expect(args).toEqual([
      '--dangerously-skip-permissions', '--add-dir', path.dirname(p.prompt_file), '--output-format', 'stream-json', '-p', expect.stringMatching(/^Ravenseat task AG7/),
    ]);
    for (const part of [p.worktree, p.prompt_file, 'attempt=a1', 'commit on your branch yourself']) expect(args.at(-1)).toContain(part);
    expect(args.join(' ')).not.toMatch(/sandbox|read-only/i);
    expect(input).toBe('');
    expect(AG.builder.settings).toEqual(['.agents', '.gemini']);
    expect(AG.builder.proves).toEqual([]);
  });

  /** One reviewer through lib/reviewerStart.js, with a fake client that says `last`. */
  async function review(last: object, { input = 'Review T1.', role = 'reviewer', review: isReview = true } = {}) {
    const dir = folder();
    const prompt = path.join(dir, isReview ? `reviewer-${role}.md` : 'triage-T1.md');
    fs.writeFileSync(prompt, input);
    const clients = { ...CL, currentHost: () => 'antigravity', host: () => AG, runsAsAgent: () => false, execution: (id: string) => ({ ...CL.execution(id), agentOf: [] }) };
    // This host's runs are prepared only (runsEndWithCommand): the command the host runs starts them.
    const run = prompt.replace(/\.md$/, '.run.json');
    const spawnRunner = () => {
      throw new Error('receive starts no run on this host');
    };
    const started = RS.startHelpers([{ role, prompt }], { root: dir, review: isReview }, { clients, spawnRunner, findProgram: () => ({ command: 'fake', pre: [] }), readyMs: 200 });
    const seen = { args: [] as string[], cwd: '' };
    const transport = (t: { args: string[]; cwd: string; onEvent: (e: object) => void }) => {
      Object.assign(seen, { args: t.args, cwd: t.cwd });
      return {
        start: async () => [{ event: 'init', conversation_id: 'c-1', init: {} }, last].forEach((e) => t.onEvent(e)),
        stop() {},
        finish: async () => ({ code: 0 }),
      };
    };
    const state = await RS.runHelper(run, { transport, program: { command: 'fake', pre: [] }, pollMs: 5 });
    const report = started.runs[0].report;
    return { ...seen, state, run, dir, prompt, report, saved: fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : null };
  }
  const result = (over: object) => ({ event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: 'FINDINGS H=0 M=0 L=0', denied_actions: [], ...over } });

  it.each([['reviewer', true], ['reviewer-security', true], ['triage', false]])('%s: the same command with the role text and a read-only instruction, and its answer is saved', async (role, isReview) => {
    const r = await review(result({}), { role, review: isReview });
    expect(r.args.slice(0, -1)).toEqual(['--dangerously-skip-permissions', '--add-dir', r.dir, '--output-format', 'stream-json', '-p']);
    expect(r.cwd).toBe(r.dir);
    const said = r.args.at(-1)!;
    const text = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'agents', `${role}.md`), 'utf8').split(/^---$/m).slice(2).join('---').replace(/\r\n/g, '\n').trim();
    expect(said.startsWith(`Your role is ${role}. `)).toBe(true);
    expect(said).toContain(text);
    expect(said).toContain('Review T1.');
    expect(said).toMatch(/you only read: change no file, commit nothing/);
    expect(r.state.outcome).toBe('done');
    expect(r.saved).toBe('FINDINGS H=0 M=0 L=0\n');
    if (isReview) expect(path.basename(r.report)).toBe(`review-${role}-antigravity.md`);
  });

  it('a denied tool, no sign-in, no quota and an empty answer save no review, also with exit 0', async () => {
    const cases: [object, string][] = [
      [{ denied_actions: [{ action: 'command', display_name: 'Bash' }] }, 'denied-tool'],
      [{ status: 'ERROR', error: 'UNAUTHENTICATED: you are not signed in' }, 'not-signed-in'],
      [{ status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded' }, 'quota'],
      [{ response: ' ' }, 'no-final-message'],
    ];
    for (const [over, why] of cases) {
      const r = await review(result(over));
      expect(r.saved, why).toBeNull();
      expect(r.state.outcome).toBe(why);
      expect(Object.keys(RS.OUTCOMES)).toContain(why);
    }
  });

  it('a text too long for a Windows command line is read from the run file', async () => {
    const r = await review(result({}), { input: `Review "T1".\n${'x'.repeat(30_000)}` });
    const said = r.args.at(-1)!;
    expect(said.length).toBeLessThan(2000);
    expect(said).toContain(r.run);
    expect(said).toMatch(/^Your role is reviewer\. .*you only read: change no file/);
    const run = JSON.parse(fs.readFileSync(r.run, 'utf8'));
    expect(run.input).toContain('x'.repeat(30_000));
    expect(run.instructions.length).toBeGreaterThan(100);
  });

  it('the program is agy on PATH, and in its installer folder when PATH does not have it', () => {
    const dir = folder();
    const bin = path.join(dir, 'agy', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'agy.exe'), '');
    const at = (env: object, platform = 'win32') => AG.programPath({ env, platform, savedPath: () => null });
    // .exe as the file is written: Linux, where this runs too, tells .EXE from .exe.
    expect(at({ PATH: bin, PATHEXT: '.exe', LOCALAPPDATA: dir })).toBe('agy');
    expect(at({ PATH: '', PATHEXT: '.exe', LOCALAPPDATA: dir })).toBe(path.join(bin, 'agy.exe'));
    expect(at({ PATH: '', PATHEXT: '.exe', LOCALAPPDATA: path.join(dir, 'none') })).toBe('agy');
    for (const x of [AG.builder, AG.helper]) expect(x.program).toMatch(/agy(?:\.exe)?$/);
  });

  it('EXT-REST-1: the saved PATH is read once in 30 seconds; agy installed on a new folder is seen after that, a removed one at once', () => {
    const bin = path.join(folder(), 'agy-bin');
    fs.mkdirSync(bin);
    const env = { PATH: '', PATHEXT: '.exe' };
    let [reads, saved, now] = [0, null as string | null, 1000];
    const at = (e: object = env) => AG.programPath({ env: e, platform: 'win32', readSaved: () => ((reads += 1), saved), now: () => now });
    expect([at(), at(), at(), reads]).toEqual(['agy', 'agy', 'agy', 1]);
    fs.writeFileSync(path.join(bin, 'agy.exe'), '');
    saved = bin;
    now += 29_999;
    expect([at(), reads]).toEqual(['agy', 1]);
    now += 1;
    expect([at(), at(), reads]).toEqual([path.join(bin, 'agy.exe'), path.join(bin, 'agy.exe'), 2]);
    fs.rmSync(path.join(bin, 'agy.exe'));
    expect([at(), reads]).toEqual(['agy', 2]);
    at({ ...env }); // another environment has its own answer
    expect(reads).toBe(3);
  });
});

describe('antigravity hooks: a run Ravenseat started is never the orchestrator (SELF-AGY-1)', () => {
  let root = '';
  beforeAll(() => {
    root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-agy-'))), 'project');
    for (const dir of ['.git', 'data']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
  });
  afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true, maxRetries: 5 }));

  /** The role and the answer of one tool call in the main checkout, for a top conversation with this environment. */
  async function ask(env: Record<string, string>, name: string, args: object) {
    const { createHost } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/hooks.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    const config = () => ({ root, baseBranch: 'main', branchPrefix: 'queue/', approvals: {}, controlFiles: {} });
    const files = { config, configFile: () => path.join(root, 'queue.config.json'), dataFolder: () => path.join(root, 'data') };
    const host = createHost({
      reads: { ...files, queue: () => null, logText: () => '' },
      shellContext: { k: config(), git: () => null, readEnvironment: () => null, dataFolder: files.dataFolder, configFile: files.configFile },
      env, enter: () => undefined, elapsed: () => 0, record: () => undefined,
    });
    const raw = { hookEventName: 'PreToolUse', conversationId: 'c-1', cwd: root, workspacePaths: [root], transcriptPath: null, toolCall: { id: 't1', name, args } };
    const runContext = await host.resolveContext(raw);
    return { role: runContext?.role, decision: (await hooks.evaluate(raw, { policy: host.decide, runContext })).decision };
  }

  it('a reviewer in the main checkout has the role reviewer and changes no file, and neither it nor a run with a task approves', async () => {
    const approve = { CommandLine: 'ravenseat approve A-1 --by orchestrator', Cwd: root };
    const write = { TargetFile: path.join(root, 'src', 'a.js'), Content: 'x' };
    expect(await ask({}, 'run_command', approve)).toMatchObject({ role: 'orchestrator', decision: undefined });
    const { HELPER_RUN_ENV } = require('../../../../plugin/scripts/orchestrator/lib/ownerWait.js'); // eslint-disable-line @typescript-eslint/no-require-imports
    for (const [env, role] of [[{ [HELPER_RUN_ENV]: '1' }, 'reviewer'], [{ RAVENSEAT_TASK_ID: 'A-1' }, 'helper']] as const) {
      expect(await ask(env, 'run_command', approve), role).toMatchObject({ decision: 'deny' });
      expect((await ask(env, 'write_to_file', write)).decision, role).toBe(role === 'reviewer' ? 'deny' : undefined);
      expect((await ask(env, 'run_command', { CommandLine: 'git log -1', Cwd: root })).role, role).toBe(role);
    }
  });
});

describe('no text for an Antigravity session or builder holds it back (SELF-AGY-1)', () => {
  const ORCHESTRATOR = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin/scripts/orchestrator/lib/clients/antigravity/ORCHESTRATOR.md'), 'utf8');

  it('none says that it stays in a sandbox, needs Claude Code or is not woken by a finished command', () => {
    const d = fixture();
    const cli = AG.forExecution('cli');
    const loop = { prompt: 'run the pulse' };
    const texts: Record<string, string> = {
      orchestrator: ORCHESTRATOR,
      addendum: JSON.stringify(AG.missionAddendum()),
      wake: [...AG.wakeLines({ command: 'ravenseat wait --pulse' }), ...AG.scheduleLines(loop).start].join('\n'),
      helper: AG.helper.note,
      'builder start': [WH.SAY.placed, WH.SAY.own, WH.SAY.notSetUp, WH.SAY.failed('EACCES')].join('\n'),
    };
    // The hooks' own texts: every line of their code, the comments left out.
    for (const file of ['policy.js', 'policyAntigravity.js']) {
      const code = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin/scripts/orchestrator/lib/clients/antigravity', file), 'utf8');
      texts[file] = code.split(/\r?\n/).filter((l) => !/^\s*(?:\/\/|\/\*|\*)/.test(l)).map((l) => l.replace(/\s\/\/ .*$/, '')).join('\n');
      expect(texts[file], file).toContain("kind: 'deny'");
    }
    for (const role of ['track', 'track-d', 'researcher', 'reviewer', 'triage']) {
      texts[`native ${role}`] = AG.dispatch({ ...d, role }).message;
      texts[`cli ${role}`] = cli.dispatch({ ...d, role }).message;
      texts[`line ${role}`] = [AG.startLine({ ...d, role }), AG.resumeLine({ ...d, role })].join('\n');
    }
    for (const [name, text] of Object.entries(texts)) {
      expect(text, name).not.toMatch(/sandbox/i);
      expect(text, name).not.toMatch(/Claude Code/i);
      expect(text, name).not.toMatch(/not proven|do(?:es)? not say that a finished command|no write tools|build plan/i);
    }
    expect(texts.wake).toMatch(/a finished background command wakes this conversation/);
    expect(ORCHESTRATOR).toMatch(/its end wakes this conversation/);
  });
});

describe('antigravity stream-json reducer', () => {
  const run = (list: object[], id = 'a1') => list.reduce((s, ev) => events.reduce(s, events.parse(JSON.stringify(ev))), events.initial(id));

  it('a soft-deny is blocked even when the process exits 0', () => {
    const state = run([
      { type: 'init', conversation_id: 'c-99', cwd, permission_mode: 'default' },
      { type: 'step_update', conversation_id: 'c-99', soft_denied: true, reason: 'run_command requires user approval' },
      { type: 'result', status: 'ok', result: 'Could not run command' },
    ]);
    const done = events.finish(state, { exitCode: 0 });
    expect(done.state).toBe('blocked');
    expect(done.usage).toBeNull();
    expect(done.softDenied).toHaveLength(1);
  });

  it('a clean run completes; exit, signal and late events are reconciled', () => {
    const ok = run(
      [
        { type: 'init', conversation_id: 'c-100', cwd },
        { type: 'step_update', usage: { input_tokens: 100, output_tokens: 25, cached_input_tokens: 40 } },
        { type: 'result', status: 'ok', result: 'RESULT status=DONE' },
      ],
      'a2',
    );
    expect(ok.usage).toEqual({ input: 100, output: 25, cached: 40 });
    expect(events.finish(ok, { exitCode: 0 }).state).toBe('completed');
    expect(events.finish(ok, { exitCode: 1 }).state).toBe('failed');
    expect(events.finish(ok, { exitCode: 0, signal: 'SIGTERM' }).state).toBe('interrupted');
    expect(() => events.reduce(ok, { type: 'step_update' })).toThrow(/terminal/);
    expect(() => events.parseUsage({ input_tokens: 10, output_tokens: 1, cached_input_tokens: 20 })).toThrow(/Cached/);
  });

  it('an unknown result status fails, and an error event keeps a string error', () => {
    const odd = run([{ type: 'init' }, { type: 'result', status: 'cancelled' }]);
    expect(odd.state).toBe('failed');
    const err = run([{ type: 'init' }, { type: 'error', error: { code: 5 } }]);
    expect(err.state).toBe('failed');
    expect(typeof err.error).toBe('string');
    expect(events.finish(run([{ type: 'init' }]), { exitCode: 0 }).state).toBe('failed');
    expect(() => events.parse('[]')).toThrow(/Invalid/);
    expect(() => run([{ type: 'init' }, { type: 'init' }])).toThrow(/init/);
  });

  it('a result event without a status never completes (review L4)', () => {
    for (const status of [undefined, null, '', '  ', 7]) {
      const state = run([{ type: 'init' }, { type: 'result', status, result: 'RESULT status=DONE' }]);
      expect(state.state, String(status)).toBe('failed');
      expect(state.error).toMatch(/without a status/);
      expect(events.finish(state, { exitCode: 0 }).state).toBe('failed');
    }
    // An error or a soft-deny still says what happened, status or not.
    expect(run([{ type: 'init' }, { type: 'result', error: 'boom' }]).error).toBe('boom');
    expect(run([{ type: 'init' }, { type: 'result', soft_denied: true }]).state).toBe('blocked');
  });
});

// Short lines from a real run of agy 1.6.4 (27 Dec 2026): two tools were denied, and it still said SUCCESS and exited 0.
describe('antigravity events of a run that is followed live', () => {
  const INIT = { event: 'init', conversation_id: 'c-1', init: { model: 'm', cwd, tools: ['run_command'], permission_mode: 'request-review' } };
  const STEP = {
    event: 'step_update',
    step_update: {
      conversation_id: 'c-1', step_index: 3, state: 'DONE', step_type: 'agent_response',
      usage: { input_tokens: 2622, output_tokens: 349, thinking_tokens: 210, cache_read_tokens: 11370, total_tokens: 2971 },
    },
  };
  const TOOL = { event: 'step_update', step_update: { conversation_id: 'c-1', step_index: 4, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command' } };
  const DENIED = {
    event: 'result',
    result: {
      conversation_id: 'c-1', status: 'SUCCESS', response: '', num_turns: 1,
      usage: { input_tokens: 16410, output_tokens: 530, thinking_tokens: 272, cache_read_tokens: 11370, total_tokens: 16940 },
      denied_actions: [{ action: 'command', display_name: 'Bash' }],
    },
  };
  const result = (over: object) => ({ event: 'result', result: { ...DENIED.result, response: 'RESULT status=DONE', denied_actions: [], ...over } });
  const read = (...list: object[]) => {
    const one = {};
    return list.map((e) => events.readEvent(e, one)).at(-1);
  };
  const whole = (last: object) => [INIT, STEP, last].reduce((s, ev) => events.reduce(s, events.parse(JSON.stringify(ev))), events.initial('a1'));

  it('a result with denied actions is never completed, also with SUCCESS and exit 0', () => {
    for (const response of ['', 'RESULT status=DONE']) {
      const state = whole({ event: 'result', result: { ...DENIED.result, response } });
      expect(state.state).toBe('blocked');
      expect(events.finish(state, { exitCode: 0 })).toMatchObject({ state: 'blocked', error: 'Denied in headless mode: command (Bash)' });
    }
    expect(whole(result({ denied_actions: { action: 'command' } })).state).toBe('blocked');
    for (const denied_actions of [[], null, undefined]) expect(whole(result({ denied_actions })).state).toBe('completed');
  });

  it('readEvent: a denied tool ends the run without success and says which one', () => {
    expect(read(INIT, STEP, TOOL, DENIED)).toMatchObject({
      finished: true, success: false, failure: 'denied-tool', error: 'Denied in headless mode: command (Bash)', session: 'c-1',
      usage: { input: 27780, output: 530, cached: 11370 },
    });
  });

  it('readEvent: a clean run gives its session, its work and its last message, and no text in the log', () => {
    expect(read(INIT)).toEqual({ log: { kind: 'init' }, session: 'c-1' });
    expect(read(INIT, TOOL)).toEqual({ log: { kind: 'step_update', item: 'run_command' }, work: true });
    expect(read(INIT, STEP, result({}))).toEqual({
      log: { kind: 'result' }, finished: true, success: true, session: 'c-1', text: 'RESULT status=DONE', failure: null,
      usage: { input: 27780, output: 530, cached: 11370 },
    });
  });

  it('REVIEW-BLOCKED-1: a reviewer whose final message says REVIEW BLOCKED is no review, with its reason', () => {
    const said = (response: string) => {
      const run = { review: true };
      const text = [INIT, STEP, result({ response })].map((e) => AG.helper.readEvent(e, run)).at(-1).text;
      return RI.fileReportsOf([{ name: 'review-reviewer-antigravity.md', time: '2026-12-27T11:00:00.000Z', text }], ['reviewer'], QL, { clients: ['antigravity'] })[0];
    };
    expect(said('REVIEW BLOCKED: no file could be opened\nFINDINGS H=0 M=0 L=0')).toMatchObject({
      report: null, problem: 'it could not read the change (REVIEW BLOCKED: no file could be opened)',
    });
    expect(said('FINDINGS H=0 M=0 L=0\nUnverified: one point, because no server.')).toMatchObject({ report: { counts: { H: 0, M: 0, L: 0 } } });
  });

  it('readEvent: not signed in, no quota left and an empty answer are named, never a success', () => {
    const cases: [object, string][] = [
      [result({ status: 'ERROR', error: 'UNAUTHENTICATED: you are not signed in' }), 'not-signed-in'],
      [result({ status: 'ERROR', error: { message: 'RESOURCE_EXHAUSTED: quota exceeded' } }), 'quota'],
      [result({ status: 'ERROR', error: 'something else' }), 'error'],
      [result({ response: ' ' }), 'no-final-message'],
    ];
    for (const [last, failure] of cases) expect(read(INIT, last), failure).toMatchObject({ finished: true, success: false, failure, log: { failure } });
    const bare = read(INIT, { event: 'error', error: { message: 'not logged in' } });
    expect(bare).toEqual({ log: { kind: 'error', failure: 'not-signed-in' }, error: 'not logged in' });
  });

  it('AGY-REVIEW-REST-1: a usage of null, in a step or in the result, keeps the numbers that came before', () => {
    const none = { event: 'step_update', step_update: { conversation_id: 'c-1', usage: null } };
    expect(read(INIT, STEP, none, result({ usage: null })).usage).toEqual({ input: 13992, output: 349, cached: 11370 });
  });

  it('readEvent: an event that does not fit is logged as refused and ends nothing', () => {
    for (const odd of [result({}), { nothing: 1 }, null]) expect(read(odd as object)).toEqual({ log: { kind: expect.any(String), refused: true } });
    expect(read(INIT, result({}), TOOL)).toEqual({ log: { kind: 'step_update', item: 'run_command', refused: true } });
  });
});

describe('antigravity work kinds and tool paths', () => {
  it('callKind classifies bookkeeping, waits, reads and work', () => {
    expect(work.callKind({ name: 'update_steps', args: { Steps: ['Testing'] } })).toEqual({ kind: 'bookkeeping' });
    expect(work.callKind({ name: 'schedule', args: { DurationSeconds: 60 } })).toEqual({ kind: 'wait' });
    expect(work.callKind({ name: 'manage_task', args: { Action: 'status', TaskId: 't1' } })).toEqual({ kind: 'wait' });
    expect(work.callKind({ name: 'run_command', args: { CommandLine: 'Start-Sleep -Seconds 5' } })).toEqual({ kind: 'wait' });
    const r = work.callKind({ name: 'read_file', args: { Path: '/a.js', StartLine: 1 } });
    expect(r.kind).toBe('read');
    expect(r.key.startsWith('read_file:')).toBe(true);
    const ro = work.callKind({ name: 'run_command', args: { CommandLine: 'git status' } }, { readOnlyBash: turnTools.readOnlyBash });
    expect(ro.kind).toBe('read');
    expect(work.callKind({ name: 'write_file', args: { Path: '/a.js' } })).toEqual({ kind: 'work' });
  });

  it('targets resolves relative paths, keeps outside paths for the policy, and refuses a write without a target', () => {
    expect(targets('write_file', { Path: 'src/app.js' }, cwd)).toEqual([path.resolve(cwd, 'src/app.js')]);
    expect(targets('edit_file', { TargetFile: '../outside.json' }, cwd)).toEqual([path.resolve(cwd, '../outside.json')]);
    expect(targets('run_command', { CommandLine: 'ls' }, cwd)).toEqual([]);
    expect(() => targets('edit_file', {}, cwd)).toThrow(/Missing target path/);
    expect(() => targets('write_file', { Path: 42 }, cwd)).toThrow(/non-empty string/);
    expect(() => targets('write_file', { Path: 'a' }, 'relative')).toThrow(/absolute/);
  });

  it('AGY-REVIEW-REST-1: a notebook edit names its file as NotebookPath or notebook_path, judged as any other path', () => {
    for (const key of ['NotebookPath', 'notebook_path']) {
      expect(targets('notebook_edit', { [key]: 'a.ipynb' }, cwd), key).toEqual([path.resolve(cwd, 'a.ipynb')]);
      expect(() => targets('notebook_edit', { Path: 'a.ipynb', [key]: 'CLAUDE.md ' }, cwd), key).toThrow(/refused/);
    }
  });

  it('refuses paths Windows would read as another file (security M2)', () => {
    for (const p of [' C:\\repo\\.queue\\queue.json', 'CLAUDE.md ', 'x.txt.', 'a.txt:stream', 'dir. /a.js', 'a\nb']) {
      expect(() => targets('write_file', { Path: p }, cwd), p).toThrow(/refused|line breaks/);
      expect(() => targets('read_file', { Path: p }, cwd), p).toThrow(/refused|line breaks/);
    }
    expect(targets('write_file', { Path: 'C:\\repo\\a.js' }, cwd)).toHaveLength(1);
    expect(targets('write_file', { Path: '../up/./a.js' }, cwd)).toEqual([path.resolve(cwd, '../up/a.js')]);
  });
});

describe('antigravity setup plan (data only)', () => {
  const abs = (p: string) => path.resolve('/opt/ravenseat', p);

  it('hooks.json in the named-group form, every handler with a timeout', () => {
    const hookPlan = buildHookPlan({ node: abs('node'), bridge: abs('bridge.cjs'), policy: abs('policy.cjs') });
    expect(hookPlan.installed).toBe(false);
    expect(hookPlan.targetFile).toBe('hooks.json');
    const group = hookPlan.hooksJson['ravenseat-guards'];
    expect(typeof group.PreToolUse[0].matcher).toBe('string');
    expect(Array.isArray(group.PreToolUse[0].hooks)).toBe(true);
    expect(group.PostToolUse[0].matcher).toBe('*');
    // Every tool reaches the PreToolUse hook, MCP and unknown ones included (security M3).
    expect(group.PreToolUse[0].matcher).toBe('*');
    for (const ev of ['SessionStart', 'PreInvocation', 'Stop']) {
      expect(group[ev][0].type).toBe('command');
      expect(group[ev][0].timeout).toBe(20);
    }
    expect(() => buildHookPlan({ node: 'node', bridge: abs('b'), policy: abs('p') })).toThrow(/Absolute/);
    expect(() => buildHookPlan({ node: abs('n'), bridge: abs('b'), policy: abs('p'), timeout: 0 })).toThrow(/timeout/);
    expect(() => buildHookPlan({ node: 'C:\\a&b\\node.exe', bridge: abs('b'), policy: abs('p'), platform: 'win32' })).toThrow();
  });

  it('win32: the plan names the shell, PowerShell gets the call operator, and $ and backtick are refused (review L3)', () => {
    const win = { node: 'C:\\Program Files\\nodejs\\node.exe', bridge: 'C:\\rs\\bridge.cjs', policy: 'C:\\rs\\policy.cjs', platform: 'win32' };
    const cmdOf = (plan: { hooksJson: Record<string, { Stop: { command: string }[] }> }) => plan.hooksJson['ravenseat-guards'].Stop[0].command;

    const cmd = buildHookPlan(win);
    expect(cmd.shell).toBe('cmd');
    // AG-SEC-1: cmd /c strips the outer quotes of a line that starts with one, so the cmd form starts with `call`.
    expect(cmdOf(cmd)).toBe('call "C:\\Program Files\\nodejs\\node.exe" "C:\\rs\\bridge.cjs" --policy "C:\\rs\\policy.cjs" --timeout 20');
    const ps = buildHookPlan({ ...win, shell: 'powershell' });
    expect(ps.shell).toBe('powershell');
    expect(cmdOf(ps)).toBe('& "C:\\Program Files\\nodejs\\node.exe" "C:\\rs\\bridge.cjs" --policy "C:\\rs\\policy.cjs" --timeout 20');
    for (const plan of [cmd, ps]) expect(plan.requiredChecks.join(' ')).toMatch(new RegExp(`shell.*${plan.shell}`));

    for (const shell of ['cmd', 'powershell']) {
      for (const bad of ['C:\\a$b\\node.exe', 'C:\\a`b\\node.exe', 'C:\\$(evil)\\node.exe', 'C:\\a\u201Cb\\node.exe']) {
        expect(() => buildHookPlan({ ...win, shell, node: bad }), `${shell} ${bad}`).toThrow(/safely quoted/);
      }
    }
    expect(() => buildHookPlan({ ...win, shell: 'bash' })).toThrow(/shell/);
    expect(() => buildHookPlan({ node: abs('n'), bridge: abs('b'), policy: abs('p'), platform: 'linux', shell: 'powershell' })).toThrow(/shell/);
    expect(buildHookPlan({ node: '/opt/rs/n', bridge: '/opt/rs/b', policy: '/opt/rs/policyHost.cjs', platform: 'linux' }).shell).toBe('sh');
    // Absolute by the target platform, whatever the host is (CI builds the win32 plan on ubuntu).
    expect(() => buildHookPlan({ node: 'C:\\rs\\n', bridge: 'C:\\rs\\b', policy: 'C:\\rs\\p', platform: 'linux' })).toThrow(/Absolute/);
  });

  it('plugin plan with the version the caller gives, 14 skills and 14 agents', () => {
    const hookPlan = buildHookPlan({ node: abs('node'), bridge: abs('bridge.cjs'), policy: abs('policy.cjs') });
    const plan = buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: abs('ravenseat.mjs') });
    expect(plan.installed).toBe(false);
    expect(plan.files['plugin.json']).toMatchObject({ name: 'ravenseat', version: '1.2.3' });
    expect(plan.files.skills).toHaveLength(14);
    expect(plan.files.agents).toHaveLength(14);
    expect(() => buildPluginPlan({ hookPlan, cliPath: abs('ravenseat.mjs') })).toThrow(/version/);
    expect(() => buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: 'ravenseat.mjs' })).toThrow(/cliPath/);
  });
});
