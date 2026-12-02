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
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const ORCH = path.resolve(__dirname, '..');

// One queue project in a temp folder: the main tree, its config and data folder.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guards-unparsed-'));
const data = path.join(root, 'data');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify({ tasks: [], resolved: [] }));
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

/** hook-push-guard.mjs on one command line: the decision (deny, ask) or null when it lets the line run. */
function shellHook(command: string, who: Who, tool = 'Bash'): string | null {
  const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
    input: JSON.stringify({ ...payload(who), tool_name: tool, tool_input: { command }, cwd: root }),
    encoding: 'utf8',
    cwd: root,
    env: ENV,
  });
  if (r.status !== 0 && r.status !== 2) throw new Error(`hook exit ${r.status}: ${r.stderr}`);
  if (r.status === 2) return 'deny';
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? null : null;
}

/** hook-write-guard.mjs on one Write: the decision or null. */
function writeHook(filePath: string, who: Who): string | null {
  const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-write-guard.mjs')], {
    input: JSON.stringify({ ...payload(who), tool_name: 'Write', tool_input: { file_path: filePath, content: 'x' }, cwd: root }),
    encoding: 'utf8',
    cwd: root,
    env: ENV,
  });
  if (r.status === 2) return 'deny';
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput?.permissionDecision ?? null : null;
}

// Built from parts: the program, the verb and the target.
const GIT = ['g', 'it'].join('');
const PUSH = ['pu', 'sh'].join('');
const PUSH_ARGS = 'origin feature-x';
const pushLine = `${GIT} ${PUSH} ${PUSH_ARGS}`;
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
  it.each(cases)('the main session is denied or asked (%s)', (_name, line) => {
    expect(['deny', 'ask'], line).toContain(shellHook(line, 'main'));
  });
  it('the same from the PowerShell tool', () => {
    expect(shellHook(`Invoke-Expression "${pushLine}"`, 'agent', 'PowerShell')).toBe('deny');
    expect(shellHook(`$c = "${pushLine}"; & $c`, 'main', 'PowerShell')).not.toBeNull();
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
  it('with no push word left it runs while guards.unreadCommand is off (the default), and is stopped when it is on', () => {
    expect(shellHook(allHidden, 'agent')).toBeNull();
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', guards: { unreadCommand: true } }));
    try {
      expect(shellHook(allHidden, 'agent')).toBe('deny');
      expect(shellHook(allHidden, 'main')).toBe('ask');
      // A plain command is not touched by the setting.
      expect(shellHook(`${GIT} status`, 'agent')).toBeNull();
      expect(shellHook('ls -la', 'main')).toBeNull();
    } finally {
      fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    }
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

describe('plain safe commands still pass', () => {
  const safe = [
    `${GIT} status`,
    `${GIT} log --oneline -5`,
    'npx vitest run plugin/scripts/orchestrator/__tests__/guardsUnparsedFlow.test.ts',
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
