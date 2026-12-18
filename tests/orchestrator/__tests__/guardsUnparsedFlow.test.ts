// =============================================================
// guardsUnparsedFlow.test.ts: the guards deny what they cannot read (MC-3), through the real hook-push-guard.mjs (the
// Bash, PowerShell and Monitor hook, which also guards a queue agent's shell writes to the protected paths) and the real
// hook-write-guard.mjs (the file tools).
//
// Locks: a push, or a shell write to a protected path, wrapped in `bash -c`, `sh -c`, a variable that holds the command
// (`$c`, `${c}`, `$( )`), `xargs`, `env`, a `VAR=x` prefix, or the PowerShell forms (Invoke-Expression, `& $c`,
// -EncodedCommand) is never let through: a queue agent is denied, the main session is denied or asked (as for any
// target the guard cannot determine). Plain safe commands still pass.
// The push words, the protected names and the commands are built from parts at run time: this file holds no literal
// attack line.
// =============================================================
// test-pick: stop at gates.mjs (a test-runs log row the write guard only judges; this file runs only the two guard hooks)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { seedQueue } from './helpers/seedQueue';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const TG = require('../../../plugin/scripts/orchestrator/lib/trackGuard.js');
const GUARDED_TYPES = TG.queueAgentTypes();

// One queue project in a temp folder: the main tree, its config and data folder.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guards-unparsed-'));
const data = path.join(root, 'data');
fs.mkdirSync(data, { recursive: true });
seedQueue(data, { projects: {} });
const configFile = path.join(root, 'queue.config.json');
fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
// The project knows vitest, so `npx vitest` fetches nothing (the network guard's npx rule).
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { vitest: '*' } }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));

const ENV = {
  ...process.env,
  QUEUE_FOLDER: data,
  QUEUE_CONFIG: configFile,
  QUEUE_ROOT: root,
  QUEUE_GIT: root,
  GIT_CEILING_DIRECTORIES: path.dirname(root),
};

type Who = 'agent' | 'main';
const payload = (who: Who) =>
  who === 'agent' ? { agent_type: 'ravenseat:track', agent_id: 'a-unparsed' } : {};

/** Current guards.unreadCommand value for the in-process guard calls (updated by withUnreadCommand). */
let unreadCommandSetting: unknown = undefined;

// GT-M1: the hooks' own decision functions (hook-push-guard.mjs decideShell, hook-write-guard.mjs decideWrite), imported
// as a library (the flag keeps the import from reading stdin or exiting), so a change to a hook's order or rules is what
// these cases see. In process (TSP-3, fast); the real process smoke tests live at the bottom.
(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
const { decideShell } = await import('../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
const { decideWrite } = await import('../../../plugin/scripts/orchestrator/hook-write-guard.mjs');
const HK = require('../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;

/** The test project's config, as the hooks' config() would give it here. */
const projectConfig = () => ({
  baseBranch: 'main',
  branchPrefix: 'queue/',
  root,
  controlFiles: { guard: true },
  guards: unreadCommandSetting === undefined ? {} : { unreadCommand: unreadCommandSetting },
});

/** hook-push-guard.mjs's decision for one line (decideShell): no git repo here (branch unknown), no guard log rows. */
function shellHook(command: string, who: Who, tool = 'Bash'): string | null {
  return shellDecide(command, who, tool).decision ?? null;
}

/** The rule behind shellHook's decision (decideShell's `rule`), or null. */
function shellRule(command: string, who: Who): string | null {
  return shellDecide(command, who).rule ?? null;
}

function shellDecide(command: string, who: Who, tool = 'Bash'): { decision?: string | null; rule?: string | null } {
  const p = HK.read({ ...payload(who), tool_name: tool, tool_input: { command }, cwd: root });
  return decideShell(p, {
    k: projectConfig(),
    guardedTypes: () => GUARDED_TYPES,
    git: () => null,
    dataFolder: () => data,
    configFile: () => configFile,
    env: ENV,
    readEnvironment: () => null,
    logSecretRead: () => undefined,
  });
}

/** hook-write-guard.mjs's decision for one Write (decideWrite); the main session's ask is not part of these cases. */
function writeHook(filePath: string, who: Who): string | null {
  const input = HK.read({ ...payload(who), tool_name: 'Write', tool_input: { file_path: filePath, content: 'x' }, cwd: root });
  const r = decideWrite(input, {
    dataFolder: () => data,
    config: projectConfig,
    configFile: () => configFile,
    scriptsDir: ORCH,
    guardedTypes: () => GUARDED_TYPES,
    mainAsk: () => false,
  });
  return r?.decision ?? null;
}

/** Real hook-push-guard.mjs child process (stdin -> stdout/exit). Kept for end-to-end smoke checks. */
function shellHookProcess(command: string, who: Who, tool = 'Bash'): string | null {
  const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
    input: JSON.stringify({ ...payload(who), tool_name: tool, tool_input: { command }, cwd: root }),
    encoding: 'utf8',
    cwd: root,
    env: ENV,
    timeout: 30_000,
  });
  if (r.status !== 0 && r.status !== 2) throw new Error(`hook exit ${r.status}: ${r.stderr}`);
  if (r.status === 2) return 'deny';
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? null : null;
}

/** Real hook-write-guard.mjs child process (stdin -> stdout/exit). Kept for end-to-end smoke checks. */
function writeHookProcess(filePath: string, who: Who): string | null {
  const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-write-guard.mjs')], {
    input: JSON.stringify({ ...payload(who), tool_name: 'Write', tool_input: { file_path: filePath, content: 'x' }, cwd: root }),
    encoding: 'utf8',
    cwd: root,
    env: ENV,
    timeout: 30_000,
  });
  if (r.status === 2) return 'deny';
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? null : null;
}

// Built from parts: the program, the verb and the target.
const GIT = ['g', 'it'].join('');
const PUSH = ['pu', 'sh'].join('');
const PUSH_ARGS = 'origin feature-x';
const pushLine = `${GIT} ${PUSH} ${PUSH_ARGS}`;
// A push with no refspec: the branch is the current one, which the guard cannot know here (no git repo), so a read
// push gets the main session's question (push-unknown-branch) and an unread one the unread-push question.
const unknownPush = `${GIT} ${PUSH} origin`;
// A protected path of the main tree (lib/controlFiles.js): the project's own Claude settings.
const CLAUDE_DIR = ['.cla', 'ude'].join('');
const settings = path.join(root, CLAUDE_DIR, 'settings.json').replace(/\\/g, '/');
const writeLine = `echo x > ${settings}`;
// The gate evidence store (lib/gateEvidence.js tamperReason), anywhere.
const EVIDENCE = ['gate-', 'evid', 'ence.json'].join('');
const evidenceLine = `echo x > ${EVIDENCE}`;

/** PowerShell's -EncodedCommand text: base64 of UTF-16LE. */
const encoded = (line: string) => Buffer.from(line, 'utf16le').toString('base64');

/** Every wrapped form of one inner command line (xargs gets the first word as its program, the rest on stdin). */
function forms(inner: string): [string, string][] {
  const words = inner.split(' ');
  return [
    ['bash -c', `bash -c "${inner}"`],
    ['sh -c', `sh -c "${inner}"`],
    ['$c', `c="${inner}"; $c`],
    ['${c}', `c="${inner}"; \${c}`],
    ['$( )', `$(echo ${inner})`],
    ['xargs', `echo ${words.slice(1).join(' ')} | xargs ${words[0]}`],
    ['env', `env ${inner}`],
    ['env -i', `env -i ${inner}`],
    ['env -u X', `env -u X ${inner}`],
    ['env -S', `env -S "${inner}"`],
    ['VAR=x', `VAR=x ${inner}`],
    ['Invoke-Expression', `Invoke-Expression "${inner}"`],
    ['iex', `iex '${inner}'`],
    ['& $c', `$c = "${inner}"; & $c`],
    ['powershell -EncodedCommand', `powershell -EncodedCommand ${encoded(inner)}`],
    ['pwsh -enc', `pwsh -enc ${encoded(inner)}`],
  ];
}

describe('a push the guard cannot read is never let through', () => {
  // A variable that holds the verb alone: the command word is git, the subcommand is not known.
  const extra: [string, string][] = [
    ['git $s', `s=${PUSH}; ${GIT} $s ${PUSH_ARGS}`],
    ['git ${s}', `s=${PUSH}; ${GIT} \${s} ${PUSH_ARGS}`],
    ['git $(echo)', `${GIT} $(echo ${PUSH}) ${PUSH_ARGS}`],
  ];
  const cases = [...forms(pushLine), ...extra];
  it.each(cases)('a queue agent is denied (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
  // The main session with a push whose branch the guard cannot know (no refspec, no git repo here): every form, read or
  // unread, gets exactly the question (push-unknown-branch, unread-push, git-unread-subcommand or unread-encoded), never
  // a silent run. A read push of another branch is denied by push-branch, which the agent case above already covers.
  const unknownCases: [string, string][] = [
    ...forms(unknownPush),
    ['git $s', `s=${PUSH}; ${GIT} $s origin`],
    ['git ${s}', `s=${PUSH}; ${GIT} \${s} origin`],
    ['git $(echo)', `${GIT} $(echo ${PUSH}) origin`],
  ];
  it.each(unknownCases)('the main session is asked (%s)', (_name, line) => {
    expect(shellHook(line, 'main'), line).toBe('ask');
  });
  it('the same from the PowerShell tool', () => {
    expect(shellHook(`Invoke-Expression "${pushLine}"`, 'agent', 'PowerShell')).toBe('deny');
    expect(shellHook(`$c = "${pushLine}"; & $c`, 'main', 'PowerShell')).toBe('ask');
  });
});

describe('a program built from pieces in variables', () => {
  // The program in pieces, the verb in plain text: the word push is enough to stop it.
  const programHidden = `x=${GIT.slice(0, 2)}; y=${GIT.slice(2)}; $x$y ${PUSH} ${PUSH_ARGS}`;
  // Everything in pieces: no push word is left, so only guards.unreadCommand stops it.
  const allHidden = `x=${GIT.slice(0, 2)}; y=${GIT.slice(2)}; p=${PUSH.slice(0, 2)}; q=${PUSH.slice(2)}; $x$y $p$q ${PUSH_ARGS}`;
  it('with the push word left, a queue agent is denied and the main session asked', () => {
    expect(shellHook(programHidden, 'agent')).toBe('deny');
    expect(shellHook(programHidden, 'main')).toBe('ask');
  });
  // SHELLWRITES-ESC-CLASS-1 fix round 1 (184535a7f, owner design 18.12): a command word only known at run time may be a
  // write to the owner record, so it fails closed as a class (owner-record-write): a queue agent is denied and the main
  // session asked, whatever guards.unreadCommand says. Before that rule the default (agents) let the main session run it.
  it('with no push word left: a queue agent is denied and the main session asked (owner-record class)', () => {
    expect(shellHook(allHidden, 'agent')).toBe('deny');
    expect(shellHook(allHidden, 'main')).toBe('ask');
    // The documented friction: a program in a variable is refused, also a harmless one.
    expect(shellHook('"$NODE" x.js', 'agent')).toBe('deny');
    expect(shellHook('"$NODE" x.js', 'main')).toBe('ask');
    // A plain command is not touched.
    expect(shellHook(`${GIT} status`, 'agent')).toBeNull();
  });
  it.each(['all', true, 'agents', 'off', false, 'typo'])(
    'guards.unreadCommand %s: a queue agent is denied and the main session asked; a plain line passes',
    (mode) => {
      withUnreadCommand(mode, () => {
        expect(shellHook(allHidden, 'agent')).toBe('deny');
        expect(shellHook(allHidden, 'main')).toBe('ask');
        expect(shellHook('"$NODE" x.js', 'agent')).toBe('deny');
        expect(shellHook('ls -la', 'main')).toBeNull();
        expect(shellHook('ls -la', 'agent')).toBeNull();
      });
    },
  );
  // The switch itself (lib/pushGuard.js assess, the unread-command rule), below the hook's owner-record class, which
  // fires first for every such line in the hook: off passes, agents denies a queue agent, all also asks the main session.
  it.each([
    ['off', null, null],
    ['agents', 'deny', null],
    ['all', 'deny', 'ask'],
  ])('lib/pushGuard.js assess, guards.unreadCommand %s: agent %s, main session %s (rule unread-command)', (mode, agent, main) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
    const at = (agentType: string | undefined) => PG.assess('"$NODE" x.js', { agentType, unreadCommand: mode, baseBranch: 'main' });
    for (const [r, want] of [[at('track'), agent], [at(undefined), main]] as const) {
      expect(r?.decision ?? null).toBe(want);
      if (want) expect(r.rule).toBe('unread-command');
    }
  });
  it('with guards.unreadCommand off the owner-record class is what stops it', () => {
    withUnreadCommand('off', () => {
      expect(shellRule(allHidden, 'agent')).toBe('owner-record-write');
      expect(shellRule(allHidden, 'main')).toBe('owner-record-write');
    });
  });
});

describe("a queue agent's shell write to a protected path the guard cannot read is denied", () => {
  it.each(forms(writeLine))('a control file of the main tree (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
  it.each(forms(evidenceLine))('the gate evidence store (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
});

describe('the write guard (file tools) on the same protected paths', () => {
  it('denies a queue agent, whatever form the path takes', () => {
    expect(writeHook(settings, 'agent')).toBe('deny');
    expect(writeHook(path.join(root, 'docs', '..', CLAUDE_DIR, 'settings.json'), 'agent')).toBe('deny');
    expect(writeHook(path.join(root, EVIDENCE), 'agent')).toBe('deny');
  });
});

/** Runs fn with guards.unreadCommand set as given (undefined = not set, the default), and puts the plain config back. */
function withUnreadCommand(mode: unknown, fn: () => void) {
  const prev = unreadCommandSetting;
  unreadCommandSetting = mode;
  try {
    fn();
  } finally {
    unreadCommandSetting = prev;
  }
}

// Fix round 1 of rest5: the ways around the reading that were still open. Each one is a push whose branch the guard
// cannot know (unknownPush), so the main session gets exactly the question and a queue agent the deny.
describe('fix round 1: keywords, runners, built command words, encoded forms, env -S and escaped quotes', () => {
  const P = unknownPush;
  const [GI, T] = [GIT.slice(0, 2), GIT.slice(2)];
  const [PU, SH] = [PUSH.slice(0, 2), PUSH.slice(2)];
  const BT = '`';
  const b64 = encoded(P);
  const bash: [string, string][] = [
    // 1. Shell keywords and runners before the command word.
    ['then', `if true; then ${P}; fi`],
    ['do', `while false; do ${P}; done`],
    ['else', `if false; then :; else ${P}; fi`],
    ['elif', `if false; then :; elif ${P}; then :; fi`],
    ['if', `if ${P}; then :; fi`],
    ['!', `! ${P}`],
    ['{', `{ ${P}; }`],
    ['(', `( ${P} )`],
    ['coproc', `coproc ${P}`],
    ['setsid', `setsid -f ${P}`],
    ['nohup', `nohup ${P}`],
    ['time -p', `time -p ${P}`],
    ['command -p', `command -p ${P}`],
    ['exec -a', `exec -a name ${P}`],
    ['builtin', `builtin ${P}`],
    ['sudo -u', `sudo -u root ${P}`],
    ['sudo -E --', `sudo -E -- ${P}`],
    ['doas -u', `doas -u root ${P}`],
    ['an unknown leading keyword', `select x in ${P}`],
    // 1. A command word built at run time, next to the push word.
    ['backticks as the command word', `${BT}printf ${GI}${BT}${T} ${PUSH} origin`],
    ['$( ) inside the command word', `${GI}$(printf ${T}) ${PUSH} origin`],
    ['a variable inside the command word', `g=${GI}; \${g}${T} ${PUSH} origin`],
    ['backticks as the subcommand', `${GIT} ${PU}${BT}printf ${SH}${BT} origin`],
    ['$( ) inside the subcommand', `${GIT} ${PU}$(printf ${SH}) origin`],
    // 2. Encoded PowerShell in the forms the flag allows.
    ['powershell -en', `powershell -en ${b64}`],
    ['pwsh -ec', `pwsh -ec ${b64}`],
    ['powershell.exe -e', `powershell.exe -e ${b64}`],
    ['pwsh --EncodedCommand', `pwsh --EncodedCommand ${b64}`],
    ['powershell /EncodedCommand', `powershell /EncodedCommand ${b64}`],
    ['pwsh -enc:<b64>', `pwsh -enc:${b64}`],
    // 3. env -S in the other ways of writing it.
    ['env -iS', `env -iS "${P}"`],
    ['env -S glued', `env -S"${P}"`],
    ['env --split-string=', `env --split-string="${P}"`],
    // 4. An escaped quote outside quotes opens no quote.
    ['\\"', `echo \\"; ${P}; echo \\"`],
    ["\\'", `echo \\'; ${P}; echo \\'`],
  ];
  it.each(bash)('a queue agent is denied (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
  it.each(bash)('the main session is asked (%s)', (_name, line) => {
    expect(shellHook(line, 'main'), line).toBe('ask');
  });
  // 1. PowerShell's call operator on a command lookup.
  const ps: [string, string][] = [
    ['& (gcm git)', `& (gcm ${GIT}) ${PUSH} origin`],
    ['& (Get-Command git)', `& (Get-Command ${GIT}) ${PUSH} origin`],
  ];
  it.each(ps)('a queue agent is denied from the PowerShell tool (%s)', (_name, line) => {
    expect(shellHook(line, 'agent', 'PowerShell'), line).toBe('deny');
  });
  it.each(ps)('the main session is asked from the PowerShell tool (%s)', (_name, line) => {
    expect(shellHook(line, 'main', 'PowerShell'), line).toBe('ask');
  });
});

// 5 and 7: lines that must run, with every guards.unreadCommand mode. A file name with "push" in it is no push.
describe('fix round 1: safe lines pass with every guards.unreadCommand mode', () => {
  const both = [
    `${GIT} diff $(${GIT} merge-base HEAD main)`,
    `${GIT} log $(${GIT} merge-base a b)..HEAD`,
    'env NODE_OPTIONS=x npx vitest run',
    'echo $HOME',
    `${GIT} add plugin/scripts/orchestrator/hook-${PUSH}-guard.mjs`,
  ];
  // A program in a variable is the documented friction (see above): since SHELLWRITES-ESC-CLASS-1 fix round 1 (owner
  // design 18.12) it fails closed as a class in every mode (owner-record-write), so a session writes the program by name.
  const hidden = [`$EDITOR ${PUSH}.md`, `$EDITOR plugin/scripts/orchestrator/hook-${PUSH}-guard.mjs`];
  for (const mode of [undefined, 'off', 'agents', 'all']) {
    const name = mode ?? 'default';
    it.each(both)(`a queue agent runs %s (unreadCommand ${name})`, (line) => {
      withUnreadCommand(mode, () => expect(shellHook(line, 'agent'), line).toBeNull());
    });
    it.each(both)(`the main session runs %s (unreadCommand ${name})`, (line) => {
      withUnreadCommand(mode, () => expect(shellHook(line, 'main'), line).toBeNull());
    });
    it.each(hidden)(`a program in a variable, %s: agent denied, main session asked (unreadCommand ${name})`, (line) => {
      withUnreadCommand(mode, () => {
        expect(shellHook(line, 'agent'), line).toBe('deny');
        expect(shellHook(line, 'main'), line).toBe('ask');
      });
    });
  }
  it('the narrowed push word still catches a hidden program next to push', () => {
    const line = `x=${GIT.slice(0, 2)}; y=${GIT.slice(2)}; $x$y "${PUSH}" origin`;
    expect(shellHook(line, 'agent')).toBe('deny');
    expect(shellHook(line, 'main')).toBe('ask');
  });
});

// Fix round 2 of rest5: the guard bypasses found in the security re-review. Each one is a push whose branch the guard
// cannot know (unknownPush), so the main session gets exactly the question and a queue agent the deny.
describe('fix round 2: dot-source, PowerShell backticks, shell flags, cmd carets, bash forms, wrappers, push word', () => {
  const P = unknownPush;
  const BT = '`';
  const [GI, T] = [GIT.slice(0, 2), GIT.slice(2)];
  const [PU, SH] = [PUSH.slice(0, 2), PUSH.slice(2)];
  const b64 = encoded(P);
  const hidden = `x=${GI}; y=${T}; $x$y`;
  const bash: [string, string][] = [
    // 3. Shell flags with -- and / prefixes, -CommandWithArgs, and PowerShell with no flag.
    ['pwsh --command', `pwsh --command "${P}"`],
    ['pwsh /Command', `pwsh /Command "${P}"`],
    ['pwsh -CommandWithArgs', `pwsh -CommandWithArgs "${P}"`],
    ['pwsh -cwa', `pwsh -cwa "${P}"`],
    ['powershell with no flag', `powershell ${P}`],
    ['powershell -NoProfile with no flag', `powershell -NoProfile ${P}`],
    // 4. cmd: carets in the inner text and /c glued to the command.
    ['cmd /c with carets', `cmd /c g^${GIT.slice(1)} ${PU}^${SH} origin`],
    ['cmd.exe /c glued', `cmd.exe /c${P}`],
    // 5. bash: -- after -c, a here-string into a shell, a process substitution into source and .
    ['bash -c --', `bash -c -- "${P}"`],
    ['bash -c with an option after it', `bash -c -e "${P}"`],
    ['bash <<<', `bash <<< "${P}"`],
    ['source <( )', `source <(echo ${P})`],
    ['. <( )', `. <(echo ${P})`],
    // 6. Wrappers that were not on the runner list.
    ['winpty', `winpty ${P}`],
    ['chroot /', `chroot / ${P}`],
    ['noglob', `noglob ${P}`],
    // 7. The push word next to a redirection, inside ${v:-…} and before a line continuation.
    ['push>/dev/null', `${hidden} ${PUSH}>/dev/null origin`],
    ['${v:-push}', `${hidden} \${v:-${PUSH}} origin`],
    ['push\\<newline>', `${hidden} ${PUSH}\\\norigin`],
    // 8. The full path of Windows PowerShell with an encoded command.
    ['powershell.exe by its full path -enc', `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -enc ${b64}`],
  ];
  it.each(bash)('a queue agent is denied (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
  it.each(bash)('the main session is asked (%s)', (_name, line) => {
    expect(shellHook(line, 'main'), line).toBe('ask');
  });
  const ps: [string, string][] = [
    // 1. PowerShell's dot-source operator, read like the call operator &.
    ['. git', `. ${P}`],
    ['. (gcm git)', `. (gcm ${GIT}) ${PUSH} origin`],
    // 2. A backtick before an ordinary character is dropped, and a backtick quote never opens a string.
    ['g`it', `${GIT[0]}${BT}${GIT.slice(1)} ${PUSH} origin`],
    ['pu`sh', `${GIT} ${PU}${BT}${SH} origin`],
    ['`" around the push', `echo ${BT}"; ${P}; echo ${BT}"`],
  ];
  it.each(ps)('a queue agent is denied from the PowerShell tool (%s)', (_name, line) => {
    expect(shellHook(line, 'agent', 'PowerShell'), line).toBe('deny');
  });
  it.each(ps)('the main session is asked from the PowerShell tool (%s)', (_name, line) => {
    expect(shellHook(line, 'main', 'PowerShell'), line).toBe('ask');
  });
  // 0. The backstop for queue agents: a git word with the push word in the subcommand position, whatever wraps it.
  // These the precise reading does not see (an unknown wrapper, a runner option that takes a value).
  const backstop: [string, string][] = [
    ['an unknown wrapper', `faketty ${P}`],
    ['timeout -s KILL', `timeout -s KILL 5 ${P}`],
    ['git.exe by a path in an unknown wrapper', `faketty C:\\Tools\\${GIT}.exe ${PUSH} origin`],
    ['a cmd caret in an unknown wrapper', `faketty g^${GIT.slice(1)} ${PU}^${SH} origin`],
  ];
  it.each(backstop)('a queue agent is denied by the backstop (%s)', (_name, line) => {
    expect(shellHook(line, 'agent'), line).toBe('deny');
  });
  it.each(backstop)('a queue agent is denied by the backstop from the PowerShell tool (%s)', (_name, line) => {
    expect(shellHook(line, 'agent', 'PowerShell'), line).toBe('deny');
  });
});

describe('plain safe commands still pass', () => {
  const safe = [
    `${GIT} commit -m "fix ${PUSH} guard"`,
    'time npm test',
    `${GIT} status`,
    `${GIT} log --oneline -5`,
    'npx vitest run tests/orchestrator/__tests__/guardsUnparsedFlow.test.ts',
    `bash -c "${GIT} status"`,
    `env FOO=1 ${GIT} log -1`,
    'find . -name "*.ts" | xargs grep -n describe',
  ];
  it.each(safe)('a queue agent runs %s', (line) => {
    expect(shellHook(line, 'agent')).toBeNull();
  });
  it.each(safe)('the main session runs %s', (line) => {
    expect(shellHook(line, 'main')).toBeNull();
  });
});

describe('BATCH-S5 fix round 2 (M1): the gate budget history is closed to queue agents', () => {
  // Built from parts like the other protected names here.
  const BUDGET = ['gate', 'budget', 'runs'].join('-') + '.jsonl';
  it('the file tools: a queue agent is denied in the data folder (and its temp file), elsewhere and for the main session it passes', () => {
    expect(writeHook(path.join(data, BUDGET), 'agent')).toBe('deny');
    expect(writeHook(path.join(data, `${BUDGET}.7.tmp`), 'agent')).toBe('deny');
    expect(writeHook(path.join(data, BUDGET.toUpperCase()), 'agent')).toBe('deny');
    expect(writeHook(path.join(data, BUDGET), 'main')).toBeNull();
    expect(writeHook(path.join(root, 'src', BUDGET), 'agent')).toBeNull();
    expect(writeHook(path.join(data, `my-${BUDGET}`), 'agent')).toBeNull();
  });
  it('the shell: a queue agent line that names it is denied (bash and PowerShell), the main session passes', () => {
    const rows = Array.from({ length: 2 }, () => '{"source":"gates.mjs","mode":"some","picked":1,"run_s":5000}').join('\\n');
    for (const line of [
      `printf '${rows}' >> data/${BUDGET}`,
      `echo x > "data/gate-\\budget-runs.jsonl"`,
      `Add-Content -Path data\\${BUDGET} -Value x`,
      `cat data/${BUDGET}`,
    ]) {
      expect(shellHook(line, 'agent'), line).toBe('deny');
      expect(shellHook(line, 'agent', 'PowerShell'), line).toBe('deny');
    }
    expect(shellHook(`cat data/${BUDGET}`, 'main')).toBeNull();
  });
});

describe('real hook processes end to end (stdin -> stdout/exit, TSP-3)', () => {
  it('hook-push-guard.mjs denies an unread push for a queue agent, asks the main session and passes a safe command', () => {
    expect(shellHookProcess(`bash -c "${unknownPush}"`, 'agent')).toBe('deny');
    expect(shellHookProcess(`bash -c "${unknownPush}"`, 'main')).toBe('ask');
    expect(shellHookProcess(`bash -c "${writeLine}"`, 'agent')).toBe('deny');
    expect(shellHookProcess(`bash -c "${evidenceLine}"`, 'agent')).toBe('deny');
    expect(shellHookProcess(`${GIT} status`, 'agent')).toBeNull();
  });

  it('hook-write-guard.mjs denies protected control and evidence files for a queue agent and passes a normal file', () => {
    expect(writeHookProcess(settings, 'agent')).toBe('deny');
    expect(writeHookProcess(path.join(root, EVIDENCE), 'agent')).toBe('deny');
    expect(writeHookProcess(path.join(root, 'src', 'ok.ts'), 'agent')).toBeNull();
  });
});
