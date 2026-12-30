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
import { asks, says, waitingGit, writeSession } from './codexSessionRows';
/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/hooks.js');
const { createHost } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/policyCodex.js');
const bridge = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/bridge.cjs');
const { HOOK_TIMEOUT_SEC } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const { BUDGET_MS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policyAntigravity.js');
const { TEXT } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/takeoverReminder.js');
const PE = require('../../../../plugin/scripts/orchestrator/lib/prepushEvidence.js');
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
  (globalThis as Row).RAVENSEAT_HOOK_LIBRARY = true; // a test here can load the hook before the host does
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
      await lines([`ravenseat approve A-1 ${byOwner}`, 'ravenseat merge A-1 --allow-guard'], /owner|guard/i);
    }
    // As in Claude Code: the CLI gets the word the shell built, and refuses the owner's there (approval/hostOwner.js).
    await passes('Bash', { command: 'ravenseat approve A-1 --by $WHO' });
  });

  it('a protected write: by a patch, with any target in it, and in a shell line', async () => {
    for (const file of ['data/queue.json', 'queue.config.json', 'CLAUDE.md', 'AGENTS.md', '.claude/settings.json']) {
      await denied('apply_patch', { command: patch('src/a.js', file) }, /guard|Held/i);
      await denied('Bash', { command: `apply_patch <<'EOF'\n${patch(file)}\nEOF` }, /guard|Held/i);
    }
    await denied('Bash', { command: `apply_patch <<'EOF'\n${patch('queue.json')}\nEOF`, workdir: 'data' }, /guard|Held/i);
    await lines(['echo x > CLAUDE.md', 'cp a data/queue.json', 'git config core.hooksPath x'], /guard/i);
  });

  it('PL-FINDING-530: a PowerShell line that only reads AGENTS.md or GEMINI.md passes; a write is held, also behind a read', async () => {
    const reads = [
      'Get-FileHash AGENTS.md', '(Get-FileHash AGENTS.md,docs/ORCHESTRATOR.md).Hash', `(Get-FileHash AGENTS.md,'${root}\\GEMINI.md').Hash`, 'Get-FileHash -Algorithm SHA256 -Path AGENTS.md, GEMINI.md | Select-Object Hash, Path',
      'Get-Content -Raw AGENTS.md', 'Get-Content AGENTS.md | Select-Object -First 5; Get-Item GEMINI.md', 'Select-String -Path AGENTS.md -Pattern "two words"',
    ];
    // Read as PowerShell on Windows only (approval/shellWrites.js readLine): to bash and zsh the [0] is a glob, so it is held there.
    const indexed = '(Get-Item AGENTS.md)[0].Length';
    if (process.platform === 'win32') reads.push(indexed);
    else await lines([indexed], /guard/i);
    for (const [, ids] of CALLERS) for (const command of reads) await passes('Bash', { command }, ids);
    const read = 'Get-FileHash AGENTS.md';
    await lines(
      [
        'Set-Content AGENTS.md x', 'Copy-Item a GEMINI.md', 'Remove-Item AGENTS.md', `${read}; Remove-Item AGENTS.md`, `${read}\nSet-Content AGENTS.md x`, `${read} | Set-Content GEMINI.md`, `${read} | Out-File AGENTS.md`, `${read} > AGENTS.md`,
        `${read} | Tee-Object GEMINI.md`, `${read} && rm AGENTS.md`, `${read} & rm AGENTS.md`, `${read} | ForEach-Object { Remove-Item AGENTS.md }`, '(Get-Item AGENTS.md).Delete()', '(Get-Item AGENTS.md).IsReadOnly = 0', 'Get-Content (Remove-Item AGENTS.md)',
        // Read by one of the two shells as a text and run by the other.
        'Get-Content "`rm AGENTS.md`"', 'Get-Content "$(rm AGENTS.md)"', 'Get-Content "a\\" "; rm AGENTS.md; "', "Get-Content 'a\\' '; rm AGENTS.md; '", 'Get-Content \\"a; rm AGENTS.md; \\"', "'rm' AGENTS.md",
      ],
      /guard|Held/i,
    );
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
    // By the rule both clients share (policyAntigravity.js changesSetup, HOST-UNDO-1).
    await lines(['ravenseat setup --settings', 'ravenseat setup --claude-md', 'ravenseat setup --overwrite', 'ravenseat setup --update', 'ravenseat setup --upgrade', 'node scripts/orchestrator/setup.mjs --update'], /setup-guard: .*Codex session|a queue agent only/);
    await passes('Bash', { command: 'cat .codex/config.toml' });
    await passes('Bash', { command: 'ravenseat setup --client codex' });
    await passes('Bash', { command: 'ravenseat setup --update --dry' });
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

describe('review round 1: each of these got past the first version', () => {
  const slashes = (file: string) => file.replace(/\\/g, '/');

  it('setup --apply behind a redirect, a stray word with a separator in it, or a line break', async () => {
    const setup = ['ravenseat', 'setup', '--client', 'codex'].join(' ');
    await lines([`${setup} --undo x 2>&1 --apply`, `${setup} ";" --apply`, `${setup} "a&b" --apply`, `ravenseat setup "|" --client codex --apply`, `${setup} \`\n--apply`, `${setup}\\\n --apply`], /setup --apply|push-guard/);
    // An agent is refused the setup command by the shared guard too; the orchestrator only by this rule.
    expect(refusal(await call('PreToolUse', TOP, 'Bash', { command: `${setup} --undo x 2>&1 --apply` }))).toMatch(/setup --apply/);
  });

  it("Codex's own folder however the line writes it: the path is judged, not the text", async () => {
    const home = slashes(codexHome());
    await lines(
      [
        'cp x ~/.codex/worktrees/../hooks.json', 'cp x .co""dex/hooks.json', 'cp x .code?/hooks.json', 'cp x {src,.codex}/hooks.json', 'cp x ../codex-home/hooks.json', 'cp x ../codex-h*/hooks.json',
        // In upper case only where the file system folds case (Windows, macOS): on Linux it is another folder.
        ...(['win32', 'darwin'].includes(process.platform) ? [`cp x ${home.toUpperCase()}/hooks.json`] : []), 'cd ../codex-home && cp x hooks.json', ...(process.platform === 'win32' ? [`cp x /${home[0].toLowerCase()}${home.slice(2)}/hooks.json`] : []),
      ],
      /Hook guard/,
    );
    await lines(['cat ~/.codex/worktrees/../auth.json', 'cat ../codex-home/auth.json', 'cat ../codex-home/au""th.json', 'cd ~/.codex/rules && cat ../auth.json'], /login/);
    // A recursive read or a glob prints the login too.
    await lines(['grep -r token ~/.codex', 'grep -r token ../codex-home', 'grep -r token $CODEX_HOME', 'cat ~/.codex/*', 'cat ../codex-home/a*.json', 'rg token .codex'], /Hook guard/);
    await denied('mcp__fs__search_files', { path: codexHome(), pattern: 'token' }, /Hook guard/);
    for (const command of ['cat ../codex-home/config.toml', 'cat $CODEX_HOME/config.toml', 'git commit -m "docs: what .codex/hooks.json holds"', 'echo x > .codex/worktrees/a/notes.txt']) await passes('Bash', { command });
  });

  it('a tool whose name only starts as a read, and a file: URL in any spelling', async () => {
    for (const name of ['search_and_replace', 'find_and_replace', 'read_write_file', 'open_for_write', 'fetch_and_save']) await denied(`mcp__fs__${name}`, { path: 'CLAUDE.md', text: 'x' }, /guard/i);
    const at = slashes(root).replace(/^\//, '');
    for (const uri of [`file://localhost/${at}/CLAUDE.md`, `file:///${at}/%43LAUDE.md`, `file:///${at}/CLAUDE.md?x=1`, `file:///${at}/%zz/CLAUDE.md`]) await denied('mcp__fs__write', { uri }, /guard/i);
    await passes('mcp__fs__read_text_file', { path: 'CLAUDE.md' });
  });

  it('a private path in the value of a file flag; the value of a text flag is only text', async () => {
    await lines(['git commit --allow-empty -F "ops/my notes.txt"', 'git commit --file="ops/my notes.txt"', 'git commit -m "a b" -- "ops/my notes.txt"'], /private/);
    for (const flag of ['--file', '--mission']) expect(refusal(await call('PreToolUse', TOP, 'Bash', { command: `ravenseat add "a b" ${flag} "ops/my task.json"` })), flag).toMatch(/private/);
    for (const command of ['git commit -am "what ops/ holds"', 'git commit --message="what ops/ holds"', 'ravenseat finding "The ops folder is old" --detail "see ops/ first"']) await passes('Bash', { command });
  });

  it('a run the queue started itself, by its mark: no merge, no approval, no owner value, and no agents', async () => {
    for (const mark of [{ RAVENSEAT_HELPER_RUN: '1' }, { RAVENSEAT_TASK_ID: 'A-1' }]) {
      const host = () => hostWith({}, { env: { CODEX_HOME: codexHome(), ...mark } });
      const raw = { hook_event_name: 'PreToolUse', ...TOP, cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' } };
      expect((await host().resolveContext(raw)).role).toBe('track');
      for (const command of ['ravenseat merge A-1', 'ravenseat queue merge A-1', 'ravenseat approve A-1', `ravenseat approve A-1 ${byOwner}`, push])
        for (const event of EVENTS) expect(refusal(await call(event, TOP, 'Bash', { command }, host())), command).toMatch(/guard/i);
      expect(refusal(await call('PreToolUse', TOP, 'spawn_agent', { message: 'x' }, host()))).toMatch(/Delegation guard/);
      expect(await call('PreToolUse', TOP, 'Bash', { command: 'cat src/a.js' }, host())).toEqual({});
      // Its folder can lie outside the project, when the data folder does.
      const outside = { ...TOP, cwd: path.dirname(root) };
      expect(refusal(await call('PreToolUse', outside, 'Bash', { command: `cd ${slashes(root)} && ravenseat merge A-1` }, host()))).toMatch(/guard/i);
      expect(await call('PreToolUse', outside, 'Bash', { command: 'cat diff.patch' }, host())).toEqual({});
    }
    await passes('Bash', { command: 'ravenseat merge A-1' });
  });
});

describe('review round 2: each of these got past the second version', () => {
  const at = (file: string) => file.replace(/\\/g, '/');

  it('a read of the MCP logins Codex keeps beside its own', async () => {
    await lines(['cat ~/.codex/.credentials.json', 'cat $CODEX_HOME/.credentials.json', 'type ~\\.codex\\.credentials.json', 'cat ../codex-home/.credentials.json'], /login/);
    await denied('mcp__fs__read_file', { path: path.join(codexHome(), '.credentials.json') }, /login/);
  });

  it.each([
    ['PowerShell ends the text at \\"', 'git commit -m "x\\" > ~\\.codex\\hooks.json -m "y"'],
    ['in bash \\" opens no text', 'git commit -m \\" -m "a -m " > ~/.codex/hooks.json -m "c d"'],
    ['in PowerShell a curly quote ends a text', 'git commit -m "x” > ~\\.codex\\hooks.json -m “y z"'],
  ])('a redirect that only one reading of the quotes takes for the text of a commit: %s', async (_, command) => {
    await denied('Bash', { command }, /Hook guard/);
  });

  it('a file flag in such a line; the text of an ordinary commit still passes', async () => {
    const add = 'ravenseat add \\" --title "a --title " --file ops/task.json --detail "c d"';
    expect(refusal(await call('PreToolUse', TOP, 'Bash', { command: add }))).toMatch(/private/);
    for (const command of ['git commit -m "docs: what .codex/hooks.json holds" -m "it\'s in ops/ too"', "git commit -m 'docs: what .codex/hooks.json and ops/ hold'"]) await passes('Bash', { command });
  });

  it('a line with more folder changes than are followed; a few of them pass', async () => {
    const cds = (n: number) => Array.from({ length: n }, (_, i) => `cd d${i}`).join(' && ');
    await lines([`${cds(6)} && cat x.txt`, `${cds(6)} && cd ../../../../../../ops && cat a.txt`], /changes folder too many times/);
    await passes('Bash', { command: `${cds(4)} && cat x.txt` });
  });

  it('a queue command behind a package runner, from a marked run outside the project', async () => {
    const host = () => hostWith({}, { env: { CODEX_HOME: codexHome(), RAVENSEAT_HELPER_RUN: '1' } });
    const outside = { ...TOP, cwd: path.dirname(root) };
    for (const command of ['ravenseat merge A-1', 'npx ravenseat merge A-1', 'npx -y ravenseat merge A-1', 'npm exec ravenseat merge A-1', `cd ${at(root)} && npx ravenseat merge A-1`])
      for (const event of EVENTS) expect(refusal(await call(event, outside, 'Bash', { command }, host())), command).toMatch(/guard/i);
    expect(await call('PreToolUse', outside, 'Bash', { command: 'npx vitest run a.test.ts' }, host())).toEqual({});
  });

  it('but a marked track in its own worktree still runs its own queue commands', async () => {
    const cwd = path.join(root, '.claude', 'worktrees', 'queue-A-1');
    fs.mkdirSync(cwd, { recursive: true });
    const host = () => hostWith({}, { env: { CODEX_HOME: codexHome(), RAVENSEAT_TASK_ID: 'A-1' } });
    for (const event of EVENTS) {
      for (const command of ['ravenseat finding "The ops page is slow" --detail "seen in a test"', 'ravenseat show A-1', 'ravenseat gates --precheck'])
        expect(await call(event, { ...TOP, cwd }, 'Bash', { command }, host()), `${event}: ${command}`).toEqual({});
      expect(refusal(await call(event, { ...TOP, cwd }, 'Bash', { command: 'ravenseat merge A-1' }, host()))).toMatch(/guard/i);
    }
  });
});

describe('review round 3: each of these got past the third version', () => {
  describe('a folder change inside a nested shell string, or with an option after cd', () => {
    const LINES: [string, (file: string) => string][] = [
      ['bash -lc', (file) => `bash -lc "cd docs && cat ${file}"`],
      ['pwsh -Command', (file) => `pwsh -Command "cd docs; Get-Content ${file}"`],
      ['Set-Location -Path', (file) => `Set-Location -Path docs; Get-Content ${file}`],
      ['Set-Location -Path:', (file) => `Set-Location -Path:docs; Get-Content ${file}`],
      ['cd -P', (file) => `cd -P docs && cat ${file}`],
    ];
    beforeEach(() => {
      settings.privatePaths = [{ path: 'docs/notes/', read: false }];
    });

    it.each(LINES)('%s: a private file is refused, another one passes', async (_, line) => {
      await denied('Bash', { command: line('notes/a.txt') }, /private/);
      await passes('Bash', { command: line('guide/a.txt') });
    });

    it('the same line as a list of words', async () => {
      const words = (file: string) => ['bash', '-lc', `cd docs && cat ${file}`];
      for (const tool of ['shell', 'Bash']) {
        await denied(tool, { command: words('notes/a.txt') }, /private/);
        await passes(tool, { command: words('guide/a.txt') });
      }
    });
  });

  it.each([
    ["bash ends $'..' after an escaped quote", "git commit -m $'a\\' -m ' > ~/.codex/hooks.json -m 'c d'"],
    ['PowerShell escapes a quote with a backtick', 'git commit -m "a `" -m " > ~/.codex/hooks.json -m "c d"'],
    ['a body after <<', "git commit -F - <<X -m 'a b\nX\necho x > ~/.codex/hooks.json ; echo 'c d'"],
  ])('a line whose quotes neither reading is sure of is judged whole: %s', async (_, command) => {
    await denied('Bash', { command }, /Hook guard/);
  });

  it('an ordinary commit text with a backtick or << that names nothing closed still passes', async () => {
    for (const command of ["git commit -m 'fix: `ravenseat show` prints the id'", 'git commit -m "docs: what 1 << 3 is"']) await passes('Bash', { command });
  });

  it('a command line in a tool of another name is judged as a line, not as a path to write', async () => {
    for (const cmd of ['git log -- docs/AGENTS.md', 'cat .codex/config.toml']) await passes('exec_command', { cmd });
    await passes('mcp__run__start', { options: { script: 'git log -- docs/AGENTS.md' } });
    // What stands beside the line is still tried as a path.
    await denied('exec_command', { cmd: 'ls', output: 'CLAUDE.md' }, /guard/i);
  });
});

describe('review round 4: each of these got past the fourth version', () => {
  it('a list under a command key that holds objects is no line: what is in it is judged', async () => {
    await denied('mcp__x__apply', { script: [{ path: 'CLAUDE.md', content: 'x' }] }, /CLAUDE\.md/);
    await passes('mcp__x__apply', { script: [{ path: 'src/a.js', content: 'x' }] });
    await denied('mcp__x__apply', { script: [{ command: push }] }, /which branch is pushed|agents never push|push-guard/);
    await denied('mcp__x__apply', { command: ['git', 'push', 1] }, /push/);
  });

  // general-RV39: an odd item in the list, a list of whole lines, other keys and other names of a push tool.
  it.each([
    ['an object, null or a list among the words', [{ command: ['git', 'push', {}] }, { command: ['git', 'push', null] }, { command: ['git', 'push', ['x']] }, { command: [['git', 'push']] }, { command: ['ls', { command: push }] }]],
    ['one of several whole lines', [{ script: ['cd src', push] }, { commands: ['ls', push] }, { commands: ['git', 'push'] }]],
    ['another key', [{ commands: push }, { commandLine: push }, { command_line: push }, { cmdline: push }]],
    ["git's words, or a program's, in args", [{ args: ['push'] }, { args: ['-C', 'x', 'push', 'origin'] }, { args: 'push origin main' }, { command: 'git', args: ['push'] }, { program: 'git', args: ['push'] }, { command: 'bash', args: ['-lc', push] }]],
  ])('a push in the arguments of an unknown tool: %s', async (_, calls) => {
    for (const input of calls as Row[]) await denied('mcp__x__run', input, /which branch is pushed|agents never push|push-guard/);
  });

  it('a tool that pushes, by its name', async () => {
    for (const tool of ['git-push', 'gitpush', 'GIT_PUSH', 'git_push', 'gitPush', 'push_files', 'Gitpush', 'forcepush', 'ForcePUSH', 'Forcepush_all']) await denied(`mcp__x__${tool}`, {}, /this tool pushes/);
    for (const tool of ['pull', 'git_status']) await passes(`mcp__x__${tool}`, {});
  });

  it('SMALL11-REST-1: args beside a program given as a list, or beside one that is not read', async () => {
    const shellLine = { args: ['-lc', push] };
    for (const input of [
      { command: ['bash'], args: ['-lc', push] }, { program: ['git', '-C', 'x'], args: ['push'] }, { command: ['git'], args: ['lfs', 'push', 'origin'] },
      { args: ['lfs', 'push', 'origin'] }, { args: ['-C', 'x', 'lfs', 'push'] }, { args: ['-c', 'alias.p=push', 'p'] }, { args: 'lfs push origin' },
      { args: ['subtree', '-P', 'dir', 'push', 'origin'] }, { args: ['subtree', '-qP', 'dir', '--pre', 'dir', 'push'] }, { args: 'subtree --prefix dir push origin' },
      { command: ['git', 'subtree', '-P', 'dir', 'push'] }, { args: ['-c', 'alias.p=send-pack', 'p', 'origin'] }, { args: ['-c', 'alias.p=subtree push', 'p', 'origin'] }, { args: ['--config-env', 'alias.p=VAR', 'p'] },
      shellLine, { program: { name: 'x' }, ...shellLine }, { program: 7, args: ['push'] }, { program: 'echo', command: 'git', args: ['push'] },
    ]) await denied('mcp__x__run', input, /which branch is pushed|agents never push|push-guard/);
    await denied('mcp__x__run', { program: { name: 'x' }, args: ['-c', 'echo x > CLAUDE.md'] }, /CLAUDE\.md|guard/i);
    for (const input of [
      { args: ['subtree', '-P', 'push', 'split'] }, { args: ['lfs', 'pull'] }, { args: ['log', '--grep', 'push'] }, { args: ['add', 'push.yml'] }, { args: ['-c', 'push.default=simple', 'status'] }, { args: ['run', 'test'] }, { args: ['x', '--watch'] },
      { args: ['-c', 'print(1)'] }, { args: ['-lc', 'npm test && git status'] }, { program: { name: 'x' }, args: ['run', 'tests/a.test.ts'] },
      { command: ['npx'], args: ['vitest', 'run', 'tests/a.test.ts'] }, { command: ['npm', 'run'], args: ['test'] }, { script: ['cd src', 'ls'], args: ['x'] }, { command: ['git'], args: ['log', '--', 'src/a.js'] },
    ]) await passes('mcp__x__run', input);
  });

  it('whole lines are read in order, so a folder change reaches the next one, and the objects beside the words are paths too', async () => {
    await denied('mcp__x__run', { script: ['cd ops', 'cat a.txt'] }, /private/);
    await denied('mcp__x__apply', { script: ['ls', { path: 'CLAUDE.md' }] }, /CLAUDE\.md/);
    for (const input of [{ script: ['cd src', 'cat a.js'] }, { commands: ['npm test', 'git status'] }, { command: 'npm', args: ['test'] }, { args: ['status', 'src/a.js'] }, { command: ['git', 'commit', '-m', 'docs: say what ops/ holds'] }]) await passes('mcp__x__run', input);
  });

  it('a list of words is a line, not paths to write', async () => {
    await passes('exec_command', { command: ['git', 'log', '--', 'docs/AGENTS.md'] });
  });

  it('a line that is one path is tried as a path to write too, unless the tool is known to read', async () => {
    for (const script of ['CLAUDE.md', ['CLAUDE.md'], '.codex/hooks.json']) await denied('mcp__x__apply', { script }, /CLAUDE\.md|Hook guard/);
    await passes('mcp__fs__read_file', { script: 'CLAUDE.md' });
    await passes('exec_command', { cmd: 'ls' });
  });

  it.each([
    ["@'", `git commit -m @'\nit's -m "a\n'@ > ~/.codex/hooks.json -m "c d"`],
    ['@"', `git commit -m @"\nsay "x -m 'a\n"@ > ~/.codex/hooks.json -m 'c d'`],
    ["@' and \\r\\n", `git commit -m @' \r\nit's -m "a\r\n'@ > ~/.codex/hooks.json -m "c d"`],
  ])('a redirect after a PowerShell here-string with an odd quote in it: %s', async (_, command) => {
    await denied('Bash', { command }, /Hook guard/);
  });

  it('an ordinary commit message in a here-string still passes', async () => {
    for (const command of ["git commit -m @'\nfix: a thing\n\nIt's done, see src/a.js.\n'@", 'git commit -m @"\r\nfix: a "quoted" thing\r\n\r\nWhy: it broke.\r\n"@']) await passes('Bash', { command });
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

describe("SELF-ACCESS-1: the owner's yes in the chat, and no more limits than Claude Code has", () => {
  const approve = `ravenseat approve A-1 ${byOwner}`;
  const chat = (rows: (Row | string)[], source: unknown = 'vscode') => writeSession(path.dirname(root), rows, { source });
  const answers = async (command: string, transcript: string | null, ids: Row = TOP, host = hostWith()) => {
    const all: (string | null)[] = [];
    for (const event of EVENTS) all.push(refusal(await call(event, { ...ids, transcript_path: transcript }, 'Bash', { command }, host)));
    return all;
  };

  it('a plain yes to the question, or a line that names the step, opens it on both events', async () => {
    for (const said of [[asks('May I approve A-1?'), ...says('yes')], says('approve A-1')])
      expect(await answers(approve, chat(said)), JSON.stringify(said.at(-1))).toEqual([null, null]);
  });

  it('with approvals.ask on a yes opens nothing, and only a refusal that a yes can open says so', async () => {
    const said = chat([asks('May I approve A-1?'), ...says('yes')]);
    settings.deployCommands = ['deploy-it'];
    const way = /own yes in this chat opens it/;
    for (const text of await answers(approve, null)) expect(text).toMatch(way);
    for (const command of ['deploy-it', 'gh pr create --title x'])
      for (const text of await answers(command, said)) {
        expect(text, command).toMatch(/a yes in chat does not open it/);
        expect(text, command).not.toMatch(way);
      }
    settings.approvals = { ask: true };
    for (const text of await answers(approve, said)) {
      expect(text).toMatch(/a yes in chat does not open it/);
      expect(text).not.toMatch(way);
    }
  });

  it('SECRET-YES-1: with pull requests a yes to the false-alarm question opens merge --allow-secret, and an invented one does not', async () => {
    settings.merge = { deliver: 'pull-request' };
    const asked = asks('Is the possible secret in A-1 (secret 0123456789ab) a false alarm?');
    const merge = (said: string) => `ravenseat merge A-1 --allow${'-secret'} ${byOwner} --owner-said "${said}" --reading "A-1, secret 0123456789ab: a false alarm"`;
    expect(await answers(merge('yes'), chat([asked, ...says('yes')]))).toEqual([null, null]);
    for (const [said, file] of [['made up', chat([asked, ...says('start B-1')])], ['yes', null]] as const)
      for (const text of await answers(merge(said), file)) expect(text).toMatch(/Is the possible secret in A-1 \(secret 0123456789ab\) a false alarm\?/);
  });

  it('CLIENT-GH-POST-1: a yes to the GitHub post opens it on both events, once, and never for an agent or a marked run', async () => {
    const post = ['ravenseat pr --po', 'st'].join('');
    const session = () => chat([asks(`May I run \`${post}\`?`), ...says('yes')]);
    expect(await answers(post, chat([asks('May I approve A-1?'), ...says('yes')]))).not.toContain(null);
    for (const text of await answers(post, chat([asks(`May I run \`${post}\`?`)]))) expect(text).toMatch(/own yes in this chat opens it.*whole command/);
    expect(await answers(post, session(), { ...TOP, agent_id: 'agent-1' })).not.toContain(null);
    expect(await answers(post, session(), TOP, hostWith({}, { env: { RAVENSEAT_TASK_ID: 'B-1' } }))).not.toContain(null);
    const file = session();
    expect(await answers(post, file)).toEqual([null, null]);
    expect((await answers(post, file))[0]).toMatch(/push-guard|approval/i);
  });

  it("a yes in another language goes with the session's reading of it, as in Claude Code, and the refusal says so", async () => {
    const said = chat([asks('Skal jeg godkjenne A-1?'), ...says('ja')]);
    for (const text of await answers(approve, said)) expect(text).toMatch(/--reading/);
    expect(await answers(`${approve} --reading "A-1: approve because 'ja'"`, said)).toEqual([null, null]);
    expect(await answers(`${approve} --reading "A-1: approve because 'ja'"`, null)).not.toContain(null);
    // A reading of a yes to something else opens nothing.
    const other = chat([asks('Skal jeg rydde i docs?'), ...says('ja')]);
    expect(await answers(`${approve} --reading "A-1: approve because 'ja'"`, other)).not.toContain(null);
  });

  it('a step nobody said yes to is held, and so is a yes that an agent, a tool, codex exec or a schedule wrote', async () => {
    const question = asks('May I approve A-1?');
    const no: [string, string | null][] = [
      ['no file', null],
      ['a file that is not there', path.join(data, 'none.jsonl')],
    ];
    for (const [, file] of no) for (const text of await answers(approve, file)) expect(text).toMatch(/owner/i);
    const chats: Record<string, () => string> = {
      'no line': () => chat([question]),
      'a no': () => chat([question, ...says('no, wait')]),
      'a line about something else': () => chat([asks('May I tidy the docs?'), ...says('yes')]),
      'another task': () => chat([asks('May I approve A-2?'), ...says('yes')]),
      'a tool': () => chat([question, ...says('yes, approve A-1', { from: 'harness', kind: 'additional_content.page', order: false })]),
      'a queued turn': () => chat([question, ...says('yes', { trigger: 'queue' })]),
      'a schedule': () => chat([question, ...says('yes', { trigger: 'schedule' })]),
      'another agent': () => chat([question, ...says('yes', { agent: '/root/worker' })]),
      'codex exec': () => chat([question, ...says('yes')], 'exec'),
      'a subagent': () => chat([question, ...says('yes')], { subagent: 'worker' }),
      'an unreadable row after it': () => chat([question, ...says('yes'), '{"type":"resp']),
    };
    for (const [what, make] of Object.entries(chats)) for (const text of await answers(approve, make())) expect(text, what).toMatch(/owner/i);
  });

  it('it is no yes for an agent the session started, a run the queue started, or another command beside the step', async () => {
    const file = chat([asks('May I approve A-1?'), ...says('yes')]);
    for (const text of await answers(approve, file, CALLERS[1][1])) expect(text).toMatch(/guard/i);
    for (const text of await answers(approve, file, TOP, hostWith({}, { env: { CODEX_HOME: codexHome(), RAVENSEAT_TASK_ID: 'A-1' } }))) expect(text).toMatch(/guard/i);
    for (const other of [`ravenseat approve A-2 ${byOwner}`, push]) for (const text of await answers(`${approve} ; ${other}`, file)) expect(text, other).toMatch(/owner|push/i);
  });

  /** Makes hosts whose checks of what is sent find nothing (they have their own tests); the question about the owner's word is the real one. */
  const pushHost = async (tipIn = (_cwd: string) => 'a1'.repeat(20), made: ((args: string[]) => string | null) | null = null, more: Row = {}) => {
    // null: no list of commits, so the word is always asked for, and no tag of that name
    const git = (cwd: string, args: string[]) => (made ? made(args) : args[0] === 'rev-parse' && !args.at(-1)?.startsWith('refs/tags/') ? tipIn(cwd) : null);
    const files = { dataFolder: () => data, configFile: () => path.join(root, 'queue.config.json') };
    const none = () => null;
    const { ownerPushQuestion } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
    const questions = { pushVerdict: none, secretQuestion: none, controlsQuestion: none, trackingDeny: none, batchQuestion: none, tagOnBase: none, ownerPushQuestion: (cwd: string, k: object, x: object) => ownerPushQuestion(cwd, k, x, git), ...more };
    return (extra: Row = {}) => hostWith({}, { ...extra, shellContext: { get k() { return config(); }, git, questions, readEnvironment: none, ...files } });
  };

  it('SELF-REST-1: a push of another branch goes on a word or a yes that names it (PUSH-DOCS-1), else the refusal says the way; one in push.allowBranches goes on "push"', async () => {
    const host = await pushHost();
    const named = [says('push topic'), [asks('Should I push topic at a1a1a1a?'), ...says('yes')]];
    // before the call; Codex asks nothing after a refusal
    const first = async (said: ReturnType<typeof says>) => (await answers(`${push} origin topic`, chat(said), TOP, host()))[0];
    const text = await first(says('push'));
    expect(text).toMatch(/Push of topic: not the base branch.*"push" that names this branch.*their own terminal/);
    expect(text).not.toMatch(/Say yes|No word in this chat/);
    for (const said of named) expect(await answers(`${push} origin topic`, chat(said), TOP, host())).toEqual([null, null]);
    // The word that names it sends it once, on both events, and never opens the base.
    const one = chat(says('push topic'));
    expect(await answers(`${push} origin topic`, one, TOP, host())).toEqual([null, null]);
    for (const again of ['topic', 'main']) expect(await answers(`${push} origin ${again}`, one, TOP, host()), again).not.toContain(null);
    settings.push = { mode: 'threshold' }; // the other modes keep the rule
    for (const said of [says('push'), ...named]) expect(await first(said)).toMatch(/Push of topic: not the base branch.*No word in this chat opens it.*their own terminal/);
    settings.push = { allowBranches: ['topic'] };
    expect(await answers(`${push} origin topic`, chat(says('push')), TOP, host())).toEqual([null, null]);
  });

  it('SELF-REST-1: a push with a workdir is judged once, in that folder, so one yes is enough and another commit there is refused', async () => {
    const src = path.join(root, 'src');
    const inSrc = async (tips?: (cwd: string) => string) => {
      const host = await pushHost(tips);
      const ids = { ...TOP, transcript_path: chat([asks('Should I push main at a1a1a1a?'), ...says('yes')]) };
      return refusal(await call('PreToolUse', ids, 'Bash', { command: `${push} origin main`, workdir: 'src' }, host()));
    };
    expect(await inSrc()).toBeNull();
    const at = (sha: string) => (cwd: string) => (path.resolve(cwd) === src ? sha : 'c3').repeat(20);
    expect(await inSrc(at('b2'))).toMatch(/owner's own "push" in this chat/);
    expect(await inSrc(at('a1'))).toBeNull();
  });

  it('SELF-LIVE-CODEX: the owner\'s word for this project opens no push of another repository, named as the workdir or through a link', async () => {
    const other = path.join(path.dirname(root), 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    const link = path.join(root, 'link');
    fs.symlinkSync(other, link, 'junction');
    try {
      const host = await pushHost();
      const send = async (workdir: string) => refusal(await call('PreToolUse', { ...TOP, transcript_path: chat(says('push')) }, 'Bash', { command: `${push} origin main`, workdir }, host()));
      for (const dir of [other, link, path.dirname(root)]) expect(await send(dir), dir).toMatch(/workdir of this push is not in this project's repository/);
      expect(await send('src')).toBeNull();
    } finally {
      fs.rmSync(link, { force: true });
    }
  });

  it('SELF-LIVE-CODEX: a linked worktree of the project is the project; one of another repository, a broken one and a folder that is not there are not', async () => {
    const beside = (name: string) => path.join(path.dirname(root), name);
    /** A linked worktree as git makes it: a .git file, and the shared .git of its main tree through commondir. */
    const linked = (name: string, main: string) => {
      const own = path.join(main, '.git', 'worktrees', name);
      fs.mkdirSync(own, { recursive: true });
      fs.writeFileSync(path.join(own, 'commondir'), '../..\n');
      fs.mkdirSync(beside(name), { recursive: true });
      fs.writeFileSync(path.join(beside(name), '.git'), `gitdir: ${own}\n`);
      return beside(name);
    };
    const mine = linked('wt-mine', root);
    const theirs = linked('wt-theirs', beside('other-main'));
    const broken = beside('wt-broken');
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, '.git'), `gitdir: ${path.join(root, '.git', 'worktrees', 'gone')}\n`);
    const host = await pushHost();
    const send = async (workdir: string) => refusal(await call('PreToolUse', { ...TOP, transcript_path: chat(says('push')) }, 'Bash', { command: `${push} origin main`, workdir }, host()));
    expect(await send(mine)).toBeNull();
    for (const dir of [theirs, broken, beside('not-there')]) expect(await send(dir), dir).toMatch(/workdir of this push is not in this project's repository/);
  });

  it('SELF-LIVE-CODEX: in another repository only a push is held, and a helper agent gets its own refusal of a push there', async () => {
    const other = path.join(path.dirname(root), 'other');
    fs.mkdirSync(path.join(other, '.git'), { recursive: true });
    for (const [, ids] of CALLERS) await passes('Bash', { command: 'git status', workdir: other }, ids);
    const host = await pushHost();
    const [, helper] = CALLERS[1];
    for (const text of await answers(`${push} origin main`, chat(says('push')), helper, host())) expect(text).toMatch(/push/);
    const text = refusal(await call('PreToolUse', { ...helper, transcript_path: chat(says('push')) }, 'Bash', { command: `${push} origin main`, workdir: other }, host()));
    expect(text).toMatch(/push/);
    expect(text).not.toMatch(/workdir of this push/); // no word of the owner opens a push of a helper, so the folder is not the reason
  });

  it('AGY-FIX-GUARDS-1: a blank workdir and none are the folder of the session, so one yes is enough there too', async () => {
    const host = await pushHost();
    for (const more of [{}, { workdir: '' }, { workdir: ' ' }, { workdir: root }]) {
      const ids = { ...TOP, transcript_path: chat([asks('Should I push main at a1a1a1a?'), ...says('yes')]) };
      expect(refusal(await call('PreToolUse', ids, 'Bash', { command: `${push} origin main`, ...more }, host())), JSON.stringify(more)).toBeNull();
    }
  });

  it('SELF-REST-1: the owner\'s "push", or a yes to the question that names it, opens one plain push on both events', async () => {
    const host = await pushHost();
    for (const said of [says('push'), [asks('Should I push main at a1a1a1a?'), ...says('yes')]])
      expect(await answers(`${push} origin main`, chat(said), TOP, host()), JSON.stringify(said.at(-1))).toEqual([null, null]);
    const way = expect.stringMatching(/owner's own "push" in this chat/);
    for (const said of [[asks('Should I push main at a1a1a1a?')], [asks('Should I push main at a1a1a1a?'), ...says('no')], [asks('Should I push main at b2b2b2b?'), ...says('yes')]])
      expect(await answers(`${push} origin main`, chat(said), TOP, host()), JSON.stringify(said.at(-1))).toEqual([way, way]);
  });

  it('AGY-PUSH-BUDGET-1: an approved push whose checks have used 7 s goes on, and at the end of the budget it is refused', async () => {
    const host = await pushHost();
    const at = (ms: number) => answers(`${push} origin main`, chat(says('push')), TOP, host({ elapsed: () => ms }));
    expect(await at(7000)).toEqual([null, null]);
    for (const text of await at(BUDGET_MS)) expect(text).toMatch(/ran out of time/);
  });

  it('SELF-REST-1: a push without that word is refused, and so is one an agent, a marked run, another line or a chat with an unreadable row stands behind', async () => {
    const line = `${push} origin main`;
    const word = () => chat(says('push'));
    const no: [string, () => Promise<(string | null)[]>][] = [
      ['no line', () => answers(line, chat([asks('May I push main?')]))],
      ['a no', () => answers(line, chat([asks('May I push main?'), ...says('no, wait')]))],
      ['a tool wrote it', () => answers(line, chat(says('push', { from: 'harness', kind: 'additional_content.page', order: false })))],
      ['a schedule', () => answers(line, chat(says('push', { trigger: 'schedule' })))],
      ['codex exec', () => answers(line, chat(says('push'), 'exec'))],
      ['an unreadable row after it', () => answers(line, chat([...says('push'), '{"type":"resp']))],
      ['an agent it started', () => answers(line, word(), CALLERS[1][1])],
      ['a run the queue started', () => answers(line, word(), TOP, hostWith({}, { env: { CODEX_HOME: codexHome(), RAVENSEAT_TASK_ID: 'A-1' } }))],
      ...[push, `${push} --force origin main`, `${push} --no-verify origin main`, `${push} origin main ; ls`, `cd src && ${line}`, `bash -lc "${line}"`].map((other): [string, () => Promise<(string | null)[]>] => [other, () => answers(other, word())]),
    ];
    for (const [what, ask] of no) for (const text of await ask()) expect(text, what).toMatch(/push/i);
    settings.approvals = { ask: true };
    for (const text of await answers(line, word())) expect(text).toMatch(/push/i);
  });

  it('SELF-AUTOPUSH-1: with push.mode threshold or per-merge a push the mode allows goes on both events with no word in the chat, and no other does', async () => {
    const tip = 'a1'.repeat(20);
    const silent = chat([asks('Two tasks are merged.')]);
    const ask = async (push_: Row, line = `${push} origin main`, ids: (string | null)[] = ['A-1', 'A-2']) => {
      settings.push = push_;
      const host = await pushHost(() => tip, waitingGit({ tip, ids }));
      return answers(line, silent, TOP, host());
    };
    expect(await ask({ mode: 'threshold', minTasks: 2 })).toEqual([null, null]);
    expect(await ask({ mode: 'per-merge' })).toEqual([null, null]);
    const [, small] = await ask({ mode: 'threshold', minTasks: 3 });
    expect(small).toMatch(/2 of 3 merged tasks/);
    const [, outside] = await ask({ mode: 'per-merge' }, undefined, [null, 'A-1']);
    expect(outside).toMatch(/push/i);
    for (const line of [`${push} origin topic`, `${push} other main`, `${push} --force origin main`, `${push} origin main ; ls`])
      expect((await ask({ mode: 'per-merge' }, line)).at(-1), line).toMatch(/push/i);
    for (const text of await ask({ mode: 'owner', minTasks: 1 })) expect(text).toMatch(/owner's own "push" in this chat/);
  });

  // CDX-HOOK-UNREAD-1: a chat that cannot be read, by the rule of git's own pre-push (hostPush.cjs).
  const damaged = () => {
    const file = chat(says('push'));
    fs.writeFileSync(file, '{"type":"sess');
    return file;
  };
  const UNREAD: [string, () => string | null][] = [['no file', () => null], ['a file that is not there', () => path.join(data, 'none.jsonl')], ['a damaged file', damaged]];
  const GOES = /^ravenseat: this push goes on\. [^\n]*could not be checked[^\n]*$/;
  /** The answers to a push with an unread chat on both events, and the line about it. */
  const unreadPush = async (line: string, { file = null, more = {}, git = null, ids = TOP }: { file?: string | null; more?: Row; git?: ((args: string[]) => string | null) | null; ids?: Row } = {}) => {
    const notes: string[] = [];
    const host = (await pushHost(undefined, git, more))();
    const texts: (string | null)[] = [];
    for (const event of EVENTS) {
      const answer = await call(event, { ...ids, transcript_path: file }, 'Bash', { command: line }, host);
      const said = (answer.hookSpecificOutput as Row | undefined)?.additionalContext;
      if (said) notes.push(String(said));
      texts.push(refusal(answer));
    }
    return { texts, note: notes.at(-1) ?? '' };
  };
  const main = `${push} origin main`;
  const FORCE = ['--', 'force'].join('');

  it.each(UNREAD)('CDX-HOOK-UNREAD-1: with push.mode owner an ordinary push goes on with one line: %s', async (_, file) => {
    const { texts, note } = await unreadPush(main, { file: file() });
    expect(texts).toEqual([null, null]);
    expect(note).toMatch(GOES);
  });

  it('CDX-HOOK-UNREAD-1: a lone tag on the base, and a batch/ branch of the CI proof, lack only the word too', async () => {
    settings.push = { ciProof: true, ciProofWorkflows: ['ci.yml'] };
    for (const line of [`${push} origin v1`, `${push} origin main:batch/x`]) {
      const { texts, note } = await unreadPush(line, { more: { tagOnBase: (_cwd: string, _k: object, name: string) => (name === 'v1' ? 'a1a1a1a' : null) } });
      expect(texts, line).toEqual([null, null]);
      expect(note, line).toMatch(GOES);
    }
  });

  it('CDX-HOOK-UNREAD-1: only a push to the configured remote goes on with an unread chat', async () => {
    const more = { tagOnBase: (_cwd: string, _k: object, name: string) => (name === 'v1' ? 'a1a1a1a' : null) };
    const own = { ciProof: true, ciProofWorkflows: ['ci.yml'], allowBranches: ['topic'] };
    for (const [remote, open, closed] of [[undefined, 'origin', 'other'], ['upstream', 'upstream', 'origin']] as const)
      for (const ref of ['main', 'v1', 'main:batch/x', 'topic']) {
        settings = { remote, push: own };
        const goes = await unreadPush(`${push} ${open} ${ref}`, { more });
        expect(goes.texts, `${open} ${ref}`).toEqual([null, null]);
        expect(goes.note, `${open} ${ref}`).toMatch(GOES);
        const held = await unreadPush(`${push} ${closed} ${ref}`, { more });
        for (const text of held.texts) expect(text ?? 'it went on', `${closed} ${ref}`).toMatch(/owner's (own )?"push"|own terminal/);
        expect(held.note, `${closed} ${ref}`).toBe('');
      }
  });

  it('CDX-HOOK-UNREAD-1: the hook answers the call with the line once, and says nothing about the next command', async () => {
    const host = (await pushHost())();
    const ids = { ...TOP, transcript_path: null };
    const answer = await call('PreToolUse', ids, 'Bash', { command: main }, host);
    expect(answer).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: expect.stringMatching(GOES) } });
    expect(await call('PermissionRequest', ids, 'Bash', { command: main }, host)).toEqual({});
    expect(await call('PreToolUse', ids, 'Bash', { command: 'ls' }, host)).toEqual({});
  });

  it('CDX-HOOK-UNREAD-1: with the CI proof off, a missing full gate that push-check asks for is named in the line and holds nothing', async () => {
    settings = { gates: { full: ['npm run full'] }, push: { prepush: 'npm run fast' } };
    const missing = await unreadPush(main);
    expect(missing.texts).toEqual([null, null]);
    expect(missing.note).toMatch(GOES);
    expect(missing.note).toContain('No green full gate is recorded for a1a1a1a');
    settings = { gates: { full: ['npm run full'] }, push: { prepush: 'npm run fast', prepushRequired: false } };
    expect((await unreadPush(main)).note).not.toContain('full gate');
  });

  it('CDX-HOOK-UNREAD-1: a chat that can be read and holds no word still refuses the push', async () => {
    const { texts, note } = await unreadPush(main, { file: chat([asks('The build is green.')]) });
    for (const text of texts) expect(text).toMatch(/owner's own "push" in this chat/);
    expect(note).toBe('');
  });

  it('CDX-HOOK-UNREAD-1: a forced push, one that is not plain and one of an agent are refused also with an unread chat', async () => {
    for (const [, file] of UNREAD)
      for (const line of [`${push} ${FORCE} origin main`, `${push} origin +main`, `${push} origin --delete main`, `${push} --no-verify origin main`, push, `${main} ; ls`]) {
        const { texts, note } = await unreadPush(line, { file: file() });
        for (const text of texts) expect(text, line).toMatch(/push/i);
        expect(note, line).toBe('');
      }
    for (const text of (await unreadPush(main, { ids: CALLERS[1][1] })).texts) expect(text).toMatch(/push/i);
  });

  it('CDX-HOOK-UNREAD-1: the secret scan, the private files and the branch rules hold it as before', async () => {
    const found = () => 'made: a secret in this push';
    settings.push = { ciProof: true, ciProofWorkflows: ['ci.yml'] };
    for (const line of [main, `${push} origin main:batch/x`]) {
      for (const text of (await unreadPush(line, { more: { secretQuestion: found } })).texts) expect(text, line).toMatch(/a secret in this push/);
      for (const text of (await unreadPush(line, { more: { trackingDeny: () => 'made: a private file' } })).texts) expect(text, line).toMatch(/a private file/);
    }
    for (const text of (await unreadPush(`${push} origin topic`)).texts) expect(text).toMatch(/Push of topic: not the base branch/);
    for (const text of (await unreadPush(`${push} origin topic:main`, { more: { pushVerdict: () => 'made: it sends topic' } })).texts) expect(text).toMatch(/it sends topic/);
  });

  it('CDX-HOOK-UNREAD-1: a red base and a recorded red pre-push run hold it; a missing run is only said in the line', async () => {
    const tip = 'a1'.repeat(20);
    const files = ['base-health.json', PE.FILE].map((name) => path.join(data, name));
    const clean = () => files.forEach((file) => fs.rmSync(file, { force: true }));
    settings.push = { ciProof: true, ciProofWorkflows: ['ci.yml'], prepush: 'npm run fast' };
    try {
      const missing = await unreadPush(main);
      expect(missing.texts).toEqual([null, null]);
      expect(missing.note).toMatch(GOES);
      expect(missing.note).toContain('No pre-push run is recorded for a1a1a1a');
      PE.write(data, { sha: tip, ok: false, exit: 1, command: 'npm run fast' });
      for (const text of (await unreadPush(main)).texts) expect(text).toMatch(/the run on a1a1a1a1 was red/);
      fs.writeFileSync(files[1], '{');
      for (const text of (await unreadPush(main)).texts) expect(text).toMatch(/pre-push record could not be read/);
      PE.write(data, { sha: tip, ok: true, exit: 0, command: 'npm run fast' });
      const green = await unreadPush(main);
      expect(green.texts).toEqual([null, null]);
      expect(green.note).not.toContain('No pre-push run');
      fs.writeFileSync(files[0], JSON.stringify({ current: { tip, status: 'red', at: new Date().toISOString() }, history: [] }));
      for (const text of (await unreadPush(main)).texts) expect(text).toMatch(/base is red at a1a1a1a/);
    } finally {
      clean();
    }
  });

  it('CDX-HOOK-UNREAD-1: settings that let no word open a push hold it, and another push.mode lets through only what it allows', async () => {
    for (const own of [{ push: { chatWord: 'off' } }, { approvals: { ask: true } }]) {
      settings = own;
      for (const text of (await unreadPush(main)).texts) expect(text, JSON.stringify(own)).toMatch(/push/i);
    }
    const git = waitingGit({ tip: 'a1'.repeat(20), ids: ['A-1', 'A-2'] });
    settings = { push: { mode: 'threshold', minTasks: 2, allowBranches: ['topic'] } };
    expect((await unreadPush(main, { git })).texts).toEqual([null, null]);
    for (const text of (await unreadPush(`${push} origin topic`, { git })).texts) expect(text).toMatch(/push/i);
    settings = { push: { mode: 'threshold', minTasks: 3 } };
    for (const text of (await unreadPush(main, { git })).texts) expect(text).toMatch(/2 of 3 merged tasks/);
  });

  // PUSH-WORD-NO-GATES-1: config() has no gates, and here the question about that is the real one, for a push of 3 commits.
  describe('PUSH-WORD-NO-GATES-1: in a project with no gates', () => {
    const LINE = 'ravenseat: this push goes on. This project has no gates, so no gate has checked this code.';
    const NO_GATES = /3 commit\(s\) with no gates/;
    const said = () => chat(says('push'));
    const silent = () => chat([asks('The build is green.')]);
    const three = (args: string[]) => (args[0] === 'rev-list' ? '3' : args[0] === 'rev-parse' && !args.at(-1)?.startsWith('refs/tags/') ? 'a1'.repeat(20) : null);
    const ask = async (line: string, file: string | null, more: Row = {}, git: (args: string[]) => string | null = three) => {
      const { controlsQuestion } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
      const real = (cwd: string, k: object, sent: null) => controlsQuestion(cwd, k, sent, (_cwd: string, args: string[]) => git(args));
      return unreadPush(line, { file, git, more: { controlsQuestion: real, ...more } });
    };

    it('AC1: after the owner\'s "push", or their yes to the question that names it, an ordinary push goes on both events, with one line', async () => {
      for (const rows of [says('push'), [asks('Should I push main at a1a1a1a?'), ...says('yes')]]) expect(await ask(main, chat(rows)), JSON.stringify(rows.at(-1))).toEqual({ texts: [null, null], note: LINE });
    });

    it('with gates there is no such line', async () => {
      settings.gates = { quick: ['npm test'] };
      expect(await ask(main, said())).toEqual({ texts: [null, null], note: '' });
    });

    it('AC2: without the word it is refused with the same question, and so is one whose chat cannot be read', async () => {
      const { texts, note } = await ask(main, silent());
      expect(texts[0]).toMatch(NO_GATES);
      for (const text of texts) expect(text).toMatch(/owner's own "push" in this chat/);
      expect(note).toBe('');
      const unread = await ask(main, null);
      expect(unread.texts[0]).toMatch(NO_GATES);
      expect(unread.note).toBe('');
    });

    it('AC3: a forced push, a delete, a secret, a private file and a red run are refused with the word too, and the line is not said', async () => {
      const held: [string, Row, RegExp][] = [
        [`${push} ${FORCE} origin main`, {}, /push/i],
        [`${push} origin +main`, {}, /push/i],
        [`${push} origin --delete main`, {}, /push/i],
        [main, { secretQuestion: () => 'made: a secret in this push' }, /a secret in this push/],
        [main, { trackingDeny: () => 'made: a private file' }, /a private file/],
        [main, { pushVerdict: () => 'made: base is red at a1a1a1a' }, /base is red at a1a1a1a/],
      ];
      for (const [line, more, why] of held) {
        const { texts, note } = await ask(line, said(), more);
        expect(texts[0], line).toMatch(why);
        expect(texts[0], line).not.toMatch(NO_GATES);
        expect(note, line).toBe('');
      }
    });

    it('with push.mode threshold the word opens it as well, and a push without one is held as before', async () => {
      settings.push = { mode: 'threshold', minTasks: 2 };
      const waiting = waitingGit({ tip: 'a1'.repeat(20), ids: ['A-1', 'A-2'] });
      const git = (args: string[]) => (args[0] === 'rev-list' && args.at(-1)?.startsWith('refs/remotes/') ? '3' : waiting(args));
      expect(await ask(main, said(), {}, git)).toEqual({ texts: [null, null], note: LINE });
      const { texts, note } = await ask(main, silent(), {}, git);
      expect(texts[0]).toMatch(NO_GATES);
      expect(note).toBe('');
    });

    it('in every push.mode a "push" with a newer line of the owner after it is refused with the reason and the reading to add, and goes on with that reading', async () => {
      const waiting = waitingGit({ tip: 'a1'.repeat(20), ids: ['A-1', 'A-2'] });
      const git = (args: string[]) => (args[0] === 'rev-list' && args.at(-1)?.startsWith('refs/remotes/') ? '3' : waiting(args));
      for (const own of [{ mode: 'owner' }, { mode: 'threshold', minTasks: 2 }, { mode: 'per-merge' }]) {
        settings.push = own;
        const file = chat([...says('push', { at: Date.now() - 9000 }), ...says('thanks', { at: Date.now() - 5000 })]);
        const { texts, note } = await ask(main, file, {}, git);
        expect(texts[0], own.mode).toMatch(NO_GATES);
        expect(texts[0], own.mode).toMatch(/Your chat "push" did not count: a newer message of yours came after it/);
        expect(texts[0], own.mode).toMatch(/# reading: thanks/);
        expect(note, own.mode).toBe('');
        expect(await ask(`${main} # reading: thanks`, file, {}, git), own.mode).toEqual({ texts: [null, null], note: LINE });
      }
    });

    it('AC4: the same call in Claude Code, which can ask, gets the question without the word, and one line with it (PUSH-DOCS-1)', async () => {
      const { decideShell, controlsQuestion, ownerPushQuestion } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
      const none = () => null;
      const git = (_cwd: string, args: string[]) => three(args);
      const questions = { pushVerdict: none, secretQuestion: none, trackingDeny: none, batchQuestion: none, tagOnBase: none, controlsQuestion: (cwd: string, k: object, sent: null) => controlsQuestion(cwd, k, sent, git), ownerPushQuestion: (cwd: string, k: object, x: object) => ownerPushQuestion(cwd, k, x, git) };
      const ask = (transcript: string | null) =>
        decideShell({ cwd: root, permissionMode: 'default', transcript, agent: { id: null, type: null }, tool: { name: 'Bash', input: { command: main } } }, { k: config(), git, questions, readEnvironment: none, dataFolder: () => data, configFile: () => path.join(root, 'queue.config.json') });
      const answer = ask(null);
      expect(answer).toMatchObject({ decision: 'ask', rule: 'push-questions' });
      expect(answer.reason).toMatch(NO_GATES);
      const word = ask(said());
      expect(word.decision ?? null).toBeNull();
      expect(word.note).toContain('No gates are set up, so nothing automatic checked this push.');
      for (const a of [answer, word]) expect(`${a.reason} ${a.note}`).not.toContain(LINE);
    });
  });

  it('it never opens a push that is not plain, a write of queue.json, a closed path or the setup of the hooks', async () => {
    for (const [said, command] of [['push it', push], ['write queue.json', 'echo x > data/queue.json'], ['read ops/a.txt', 'cat ops/a.txt'], ['run the setup', 'ravenseat setup --client codex --apply']])
      for (const text of await answers(command, chat([asks(`May I run ${command}?`), ...says(`yes, ${said}`)]))) expect(text, command).toMatch(/guard/i);
  });

  it('a yes to a file grant is used once, and a call refused after all gives it back', async () => {
    settings.protectedPaths = ['db/'];
    const said = chat([asks('May I give A-1 the file db/x.sql?'), ...says('yes')]);
    const grant = `ravenseat edit A-1 --add-files db/x.sql ${byOwner}`;
    const once = async (command: string) => refusal(await call('PreToolUse', { ...TOP, transcript_path: said }, 'Bash', { command }));
    expect(await once(`${grant} < ops/a.txt`)).toMatch(/is private/); // after the yes was used
    expect(await once(grant)).toBeNull();
    expect(await once(grant)).toMatch(/owner/i);
  });

  it('every ordinary command of the orchestrator page and of the live trial runs', async () => {
    const page = [
      'takeover', 'show', 'orchestrator pulse --session "main" --host codex', 'fill --scratchpad "C:/tmp/s"', 'wait --pulse', 'pulse-check', 'receive A-1', 'resume A-1 --reason fix --from code --new-agent', 'merge A-1', 'merge --resume',
      'question A-1 "Which name?" --context "Two fit" --recommendation "The first"', 'resolutions --unlogged', 'resolutions --mark-logged',
    ].map((line) => `ravenseat ${line}`);
    const trial = [
      'ravenseat finding "a price of $5 is shown twice"', "ravenseat finding 'a price of $5 is shown twice'", 'Get-ChildItem src | ForEach-Object { $_.Name }', '$n = 3; Get-ChildItem src | Select-Object -First $n',
      'ravenseat gates --evidence > gates-out.txt', 'ravenseat show | Select-Object -First 5', 'Set-Location -Path src; Get-ChildItem', 'find . -name "*.js"',
    ];
    for (const command of [...page, ...trial]) await passes('Bash', { command });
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

describe('CODEX-COMPACT-1: after a compaction the leading session is told to run takeover', () => {
  /** One SessionStart through the bridge, as Codex runs it; `more` replaces or adds fields of the payload. */
  const start = async (more: Row = {}, host = hostWith()) => {
    const raw = { hook_event_name: 'SessionStart', session_id: 'thread-top', cwd: root, source: 'compact', ...more };
    let output = '';
    const code = await bridge.run({ input: Readable.from([JSON.stringify(raw)]), output: { write: (s: string) => (output += s) }, error: { write: () => undefined }, policyModule: host });
    expect(code, JSON.stringify(more)).toBe(0);
    return JSON.parse(output);
  };
  const reminder = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: TEXT.compaction } };

  it('the leading session gets the text Antigravity gives, after every compaction', async () => {
    expect(TEXT.compaction).toMatch(/ravenseat takeover/);
    expect(TEXT.compaction).not.toMatch(/Antigravity/);
    for (let i = 0; i < 2; i++) expect(await start()).toEqual(reminder);
  });

  it('a builder, a reviewer, an agent the session started and another project get nothing', async () => {
    const worktree = path.join(root, '.claude', 'worktrees', 'queue-A-1');
    fs.mkdirSync(worktree, { recursive: true });
    expect(await start({ cwd: worktree })).toEqual({});
    for (const mark of [{ RAVENSEAT_TASK_ID: 'A-1' }, { RAVENSEAT_HELPER_RUN: '1' }]) expect(await start({}, hostWith({}, { env: { CODEX_HOME: codexHome(), ...mark } })), JSON.stringify(mark)).toEqual({});
    expect(await start({ agent_id: 'thread-sub', agent_type: 'worker' })).toEqual({});
    expect(await start({ cwd: path.dirname(root) })).toEqual({});
  });

  it('another source, none, or one that is no text passes quietly, and so does a lookup that fails', async () => {
    for (const source of ['startup', 'resume', 'clear', undefined, null, 5, ['compact']]) expect(await start({ source }), String(source)).toEqual({});
    const fail = () => { throw new Error('unreadable'); };
    expect(await start({}, hostWith({}, { enter: fail }))).toEqual({});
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
    expect(bridge.DEADLINE_MS).toBeGreaterThan(BUDGET_MS);
    expect(HOOK_TIMEOUT_SEC * 1000).toBeGreaterThan(bridge.DEADLINE_MS);
  });

  it('time that runs out after the shared checks have passed is a deny too', async () => {
    for (const [tool, input] of [['Bash', { command: 'ls src' }], ['mcp__fs__save', { path: 'src/a.js' }]] as [string, object][]) {
      let asked = 0;
      expect(await call('PreToolUse', TOP, tool, input, hostWith({}, { elapsed: () => (asked++, 0) }))).toEqual({});
      // The same call again, the time up at each look at the clock in turn: always a deny, and some of them from this policy's
      // own check, which comes after the shared one has passed.
      const reasons = [];
      for (let last = asked, at = 1; at <= last; at++) {
        asked = 0;
        reasons.push(refusal(await call('PreToolUse', TOP, tool, input, hostWith({}, { elapsed: () => (++asked >= at ? BUDGET_MS : 0) }))));
      }
      for (const reason of reasons) expect(reason, tool).toMatch(/ran out of time/);
      expect(reasons.some((reason) => reason?.includes('in smaller parts')), tool).toBe(true);
    }
  });

  it('the bridge takes the shipped policy file as a policy host', () => {
    const file = require.resolve('../../../../plugin/scripts/orchestrator/lib/clients/codex/policyCodex.js');
    expect(bridge.trustedPolicyPath(file)).toBe(fs.realpathSync(file));
    expect(bridge.trustedPolicyPath(path.join(path.dirname(file), 'hooks.js'))).toBeNull();
  });
});
