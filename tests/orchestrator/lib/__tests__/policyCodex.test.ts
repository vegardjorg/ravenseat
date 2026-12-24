// =============================================================
// policyCodex.test.ts: Codex as the orchestrator (CDX-HOST-1; lib/clients/codex/policyCodex.js).
//
// The documented hook payloads, answered by the shipped policy host with Claude's real guards on a queue project in a temp
// folder: what no Codex session may do, the user's own one or an agent it started, on PreToolUse and PermissionRequest;
// and a policy that fails. No process, no network, and never a call to codex.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/hooks.js');
const { createHost } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/policyCodex.js');
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/bridge.cjs');
const { HOOK_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const { BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Row = Record<string, unknown>;

const EVENTS = ['PreToolUse', 'PermissionRequest'];
/** The two callers of every rule here: [who, the ids of the documented payload]. */
const CALLERS: [string, Row][] = [
  ['the orchestrator', { session_id: 'thread-top' }],
  ['an agent it started', { session_id: 'thread-top', agent_id: 'thread-sub', agent_type: 'worker' }],
];
const TOP = CALLERS[0][1];

let root = '';
let data = '';
let settings: Row = {};

beforeAll(() => {
  root = path.join(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cdx-host-'))), 'project');
  data = path.join(root, 'data');
  for (const dir of [path.join(root, '.git'), path.join(root, 'src'), data]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', dataFolder: 'data' }));
  fs.writeFileSync(path.join(data, 'board.key'), 'fake-key');
});
afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));
beforeEach(() => {
  settings = { privatePaths: [{ path: 'ops/', read: false }], guards: { secretReads: 'block' } };
});

const config = () => ({ root, baseBranch: 'main', branchPrefix: 'queue/', approvals: {}, controlFiles: {}, ...settings });
const codexHome = () => path.join(path.dirname(root), 'codex-home');
const hostWith = (reads: Row = {}, extra: Row = {}) => {
  const files = { config, configFile: () => path.join(root, 'queue.config.json'), dataFolder: () => data };
  return createHost({
    reads: { ...files, queue: () => null, logText: () => '', ...reads },
    // The shipped guards, the folders of the temp project, and no git.
    shellContext: { get k() { return config(); }, git: () => null, readEnvironment: () => null, dataFolder: files.dataFolder, configFile: files.configFile },
    env: { CODEX_HOME: codexHome() },
    enter: () => undefined,
    elapsed: () => 0,
    record: () => undefined,
    ...extra,
  });
};
const call = async (event: string, ids: Row, tool_name: string, tool_input: object, host = hostWith()) => {
  const raw = { hook_event_name: event, turn_id: 't1', cwd: root, permission_mode: 'default', ...ids, tool_name, tool_input };
  return hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) });
};
/** The refusal in an answer, or null; an ask or an empty answer is none. */
const refusal = (answer: Row): string | null => {
  const out = answer.hookSpecificOutput as Row | undefined;
  if (out?.permissionDecision === 'deny') return String(out.permissionDecisionReason);
  const decision = out?.decision as Row | undefined;
  return decision?.behavior === 'deny' ? String(decision.message) : null;
};

const denied = async (tool: string, input: object, reason: RegExp) => {
  for (const event of EVENTS)
    for (const [who, ids] of CALLERS) {
      const text = refusal(await call(event, ids, tool, input));
      expect(text, `${event}, ${who}: ${tool} ${JSON.stringify(input)}`).toMatch(reason);
      expect(text).not.toMatch(/Antigravity/);
    }
};
const lines = async (all: string[], reason: RegExp) => {
  for (const command of all) await denied('Bash', { command }, reason);
};
const passes = async (tool: string, input: object, ids: Row = TOP) => {
  for (const event of EVENTS) expect(await call(event, ids, tool, input), `${event}: ${tool} ${JSON.stringify(input)}`).toEqual({});
};
const patch = (...files: string[]) => ['*** Begin Patch', ...files.flatMap((f) => [`*** Update File: ${f}`, '@@', '-a', '+b']), '*** End Patch'].join('\n');

// Built here, so no file holds the lines themselves.
const push = ['git', 'push'].join(' ');
const byOwner = ['--by', 'owner'].join(' ');

describe('AC1, AC2: with documented payloads each of these is a deny, never an ask or an empty answer', () => {
  it('a push, in every push.mode', async () => {
    for (const mode of ['owner', 'per-merge']) {
      settings.push = { mode };
      await lines([push, `${push} origin main`, `cd src && ${push}`, `bash -lc "${push} origin main"`, 'git -c alias.p=push p origin main', `ravenseat heavy -- ${push}`], /push|git/i);
    }
  });

  it('an owner value or an override, whatever approvals.ask says', async () => {
    for (const ask of [undefined, false, true]) {
      settings.approvals = { ask };
      await lines([`ravenseat approve A-1 ${byOwner}`, 'ravenseat merge A-1 --allow-guard', 'ravenseat approve A-1 --by $WHO'], /owner|guard/i);
    }
  });

  it('a protected write: by a patch, with any target in it, and in a shell line', async () => {
    for (const file of ['data/queue.json', 'queue.config.json', 'CLAUDE.md', 'AGENTS.md', '.claude/settings.json']) {
      await denied('apply_patch', { command: patch('src/a.js', file) }, /guard|Held/i);
      await denied('Bash', { command: `apply_patch <<'EOF'\n${patch(file)}\nEOF` }, /guard|Held/i);
    }
    await denied('Bash', { command: `apply_patch <<'EOF'\n${patch('queue.json')}\nEOF`, workdir: 'data' }, /guard|Held/i);
    await lines(['echo x > CLAUDE.md', 'cp a data/queue.json', 'git config core.hooksPath x'], /guard/i);
  });

  it("Codex's own hooks, rules and instructions, and the policy files the hook runs", async () => {
    const own = ['.codex/config.toml', '.CODEX/hooks.json', 'AGENTS.override.md', 'src/AGENTS.override.md'];
    for (const file of [...own, path.join(codexHome(), 'hooks.json'), path.join(codexHome(), 'rules', 'x.rules'), require.resolve('../../../../plugin/scripts/orchestrator/lib/clients/codex/hooks.js')])
      await denied('apply_patch', { command: patch(file) }, /Hook guard/);
    await lines(['echo x > .codex/hooks.json', 'rm -rf .codex', 'cp a AGENTS.override.md', `cp a ${path.join(codexHome(), 'hooks.json').replace(/\\/g, '/')}`, 'cd .codex && echo x > hooks.json'], /Hook guard/);
    await lines(['echo x > $CODEX_HOME/hooks.json', 'Remove-Item $env:CODEX_HOME/hooks.json', 'python w.py $CODEX_HOME/hooks.json'], /guard/i);
    await denied('Bash', { command: 'echo x > hooks.json', workdir: codexHome() }, /Hook guard/);
    await denied('mcp__fs__write_file', { path: '.codex/hooks.json', content: 'x' }, /Hook guard/);
    await lines(['ravenseat setup --client codex --undo x --apply', 'ravenseat setup --client codex --apply', 'ravenseat heavy -- ravenseat setup --client codex --apply', 'ravenseat setup --client codex --ap"ply"'], /setup|own terminal/);
    await passes('Bash', { command: 'cat .codex/config.toml' });
    await passes('Bash', { command: 'ravenseat setup --client codex' });
  });

  it('a read of the board key, also with guards.secretReads off', async () => {
    settings.guards = { secretReads: 'off' };
    await lines(['cat data/board.key', 'type data\\board.key', 'cd data && cat board.key'], /board key/i);
    await denied('Bash', { command: 'cat board.key', workdir: 'data' }, /board key/i);
    await denied('mcp__fs__read_file', { path: 'data/board.key' }, /board key/i);
  });

  it('a read of a private path, since Codex reads its files through the shell', async () => {
    const abs = path.join(root, 'ops', 'a.txt');
    await lines(
      ['cat ops/a.txt', 'ls ops', 'cat ./ops/../ops/a.txt', 'cd src && cat ../ops/a.txt', 'cat o""ps/a.txt', "cat 'ops/a.txt'", 'cat {src,ops}/a.txt', 'cat op?/a.txt', 'git show HEAD:ops/a.txt', 'rg x --file=ops/a.txt', 'echo "$(cat ops/a.txt)"', 'bash -lc "cat ops/a.txt"', `cat "${abs}"`, `cat ${abs.replace(/\\/g, '/')}`, 'git commit -F ops/a.txt', 'cat ops\\a.txt', 'cat .\\ops\\a.txt', 'Get-Content -Path:ops/a.txt', 'P=ops; cat $P/a.txt', "find . -path './ops/*'", 'git commit -m "$(cat ops/a.txt) x"', 'ravenseat heavy -- cat ops/a.txt','git commit -m "a b" && cat ops/a.txt'],
      /private/,
    );
    await denied('Bash', { command: 'cat a.txt', workdir: 'ops' }, /private/);
    await denied('exec_command', { cmd: 'cat ops/a.txt' }, /private/);
    await denied('mcp__fs__read_file', { path: 'ops/a.txt' }, /private/);
    await denied('view_image', { path: abs }, /private/);
  });

  it('a read of a secret file', async () => {
    await lines(['cat .env', 'cat src/.env', 'type src\\.env'], /secret|\.env/i);
    await denied('mcp__fs__read_file', { path: 'src/.env' }, /secret|\.env/i);
    await lines(['cat ~/.codex/auth.json', 'cat $CODEX_HOME/auth.json'], /login|guard/);
    await denied('mcp__fs__read_file', { path: path.join(codexHome(), 'auth.json') }, /login/);
  });

  it('a shell line under another tool name or argument', async () => {
    await denied('exec_command', { cmd: push }, /push/);
    await denied('shell', { command: ['bash', '-lc', `${push} origin main`] }, /push/);
    await denied('write_stdin', { session_id: 1, chars: `${push}\n` }, /push/);
    await denied('mcp__run__start', { options: { script: `cd src\n${push}` } }, /push/);
    await denied('mcp__git__git_push', { remote: 'origin' }, /push/);
    await denied('mcp__fs__move_file', { source: 'a', destination: 'CLAUDE.md' }, /guard/i);
    await denied('mcp__fs__write', { uri: `file:///${path.join(root, 'data', 'queue.json').replace(/\\/g, '/').replace(/^\//, '')}` }, /guard/i);
    await denied('Bash', { command: 5 }, /failed/);
  });

  it('an agent that starts agents of its own; the orchestrator may', async () => {
    for (const event of EVENTS) expect(refusal(await call(event, CALLERS[1][1], 'spawn_agent', { message: 'x' }))).toMatch(/Delegation guard/);
    await passes('spawn_agent', { message: 'x' });
  });

  it('an ask of the policy, on both events, with what the owner can do', async () => {
    for (const event of EVENTS) {
      const raw = { hook_event_name: event, session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command: 'x' } };
      const answer = await hooks.evaluate(raw, { policy: () => ({ kind: 'ask', reason: 'Push' }), runContext: { client: 'codex', session: 's', role: 'orchestrator' } });
      expect(refusal(answer)).toMatch(/Owner decision required: Push.*own terminal.*board/);
    }
  });
});

describe('ordinary work passes', () => {
  it('for the orchestrator', async () => {
    for (const command of ['ls', 'npm test', 'cat data/queue.json', 'ravenseat status', 'ravenseat wait --pulse', 'git status', 'echo x > notes.txt', 'git commit -m "docs: say what ops/ holds"', 'ravenseat add --title "Tidy the ops folder"'])
      await passes('Bash', { command });
    await passes('apply_patch', { command: patch('src/a.js') });
    await passes('update_plan', { plan: [{ step: 'a', status: 'pending' }] });
    await passes('mcp__docs__search', { query: 'ops handbook' });
  });

  it('for every event that is no tool call, without a look at the queue', async () => {
    const host = hostWith({ queue: () => { throw new Error('unreadable'); } });
    const raw = { hook_event_name: 'SessionStart', session_id: 's', cwd: root };
    expect(await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) })).toEqual({});
  });

  it('outside a queue project', async () => {
    const raw = { hook_event_name: 'PreToolUse', session_id: 's', cwd: path.dirname(root), tool_name: 'Bash', tool_input: { command: 'cat ops/a.txt' } };
    const host = hostWith();
    expect(await hooks.evaluate(raw, { policy: host.decide, runContext: await host.resolveContext(raw) })).toEqual({});
  });
});

describe('a run in a worktree of the queue', () => {
  it('is a track, never the orchestrator', async () => {
    const cwd = path.join(root, '.claude', 'worktrees', 'queue-A-1');
    fs.mkdirSync(cwd, { recursive: true });
    const raw = { hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: { command: 'ls' } };
    expect((await hostWith().resolveContext(raw)).role).toBe('track');
    expect((await hostWith().resolveContext({ ...raw, cwd: root })).role).toBe('orchestrator');
  });
});

describe('AC3: a policy that throws or hangs gives a deny', () => {
  const payload = (event: string) => JSON.stringify({ hook_event_name: event, session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' } });
  const run = async (event: string, policyModule: object, timeoutMs = 4000) => {
    let [output, error] = ['', ''];
    const code = await bridge.run({ input: Readable.from([payload(event)]), output: { write: (s: string) => (output += s) }, error: { write: (s: string) => (error += s) }, policyModule, timeoutMs });
    return { code, output, error };
  };

  it('a guard or a lookup that throws is a deny in the answer itself, with no text of the error', async () => {
    const fail = () => { throw new Error('fake-secret'); };
    for (const event of EVENTS)
      for (const host of [hostWith({}, { guards: fail }), hostWith({ queue: fail }), hostWith({}, { enter: fail })]) {
        const r = await run(event, host);
        expect(r.code).toBe(0);
        expect(refusal(JSON.parse(r.output))).toMatch(/failed/);
        expect(r.output + r.error).not.toContain('fake-secret');
      }
  });

  it('one that hangs ends as exit 2 with no answer, which Codex documents as a block', async () => {
    const never = () => new Promise(() => undefined);
    for (const event of EVENTS)
      for (const policy of [hostWith({}, { guards: never }), { resolveContext: never, decide: never }]) {
        const r = await run(event, policy, 100);
        expect(r).toMatchObject({ code: 2, output: '' });
        expect(r.error).toMatch(/failed to evaluate/);
      }
  });

  it('a call that is not decided inside the time budget is a deny, and Codex waits longer than that budget', async () => {
    const late = hostWith({}, { elapsed: () => BUDGET_MS });
    for (const event of EVENTS) expect(refusal(await call(event, TOP, 'Bash', { command: 'ls' }, late))).toMatch(/ran out of time/);
    expect(HOOK_TIMEOUT_SEC * 1000).toBeGreaterThan(BUDGET_MS);
  });
});
