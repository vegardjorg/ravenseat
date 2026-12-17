// =============================================================
// pushGuardLazy.test.ts: hook-push-guard.mjs decideShell reads the git facts (branch, top level, environment file) and
// the queue's agent types only when a rule reads them, and the decision is the same as before (PUSHGUARD-LAZY-1).
// In process (the hook imported as a library, GT-M1): no child process here; the real hook process with a broken lazy
// module is tests/orchestrator/__tests__/pushGuardFailClosed.test.ts.
// Red team rows: a disguised push (git -c, env prefixes, the PowerShell tool, a git alias in a compound) is still
// denied for a queue agent, and a disguised forced push for the main session. The push words are built from parts.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
(globalThis as Record<string, unknown>).RAVENSEAT_HOOK_LIBRARY = true;
const { decideShell } = await import('../../../../plugin/scripts/orchestrator/hook-push-guard.mjs');
const HK = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js').clientFor().hooks;
const TG = require('../../../../plugin/scripts/orchestrator/lib/trackGuard.js');
const GUARDED_TYPES = TG.queueAgentTypes();

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-lazy-'));
const configFile = path.join(root, 'queue.config.json');
fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ devDependencies: { vitest: '*' } }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));

const GIT = ['g', 'it'].join('');
const PUSH = ['pu', 'sh'].join('');

type Who = 'track' | 'reviewer' | 'main';
const who = (w: Who) => (w === 'main' ? {} : { agent_type: `ravenseat:${w}`, agent_id: `a-${w}` });

/** decideShell for one line, with counting stand-ins for git, the agent types and the environment file. */
function decide(command: string, w: Who, { tool = 'Bash', branch = 'queue/PG-LAZY' } = {}) {
  const calls = { git: [] as string[][], types: 0, environment: 0, budget: [] as string[] };
  const p = HK.read({ ...who(w), tool_name: tool, tool_input: { command }, cwd: root });
  const r = decideShell(p, {
    k: { baseBranch: 'main', branchPrefix: 'queue/', root, controlFiles: { guard: true }, guards: {} },
    guardedTypes: () => {
      calls.types++;
      return GUARDED_TYPES;
    },
    git: (_cwd: string, args: string[]) => {
      calls.git.push(args);
      if (args.includes('--abbrev-ref')) return branch;
      if (args.includes('--show-toplevel')) return root;
      return null;
    },
    budgetDue: (step: string) => calls.budget.push(step),
    dataFolder: () => root,
    configFile: () => configFile,
    env: { ...process.env, QUEUE_ROOT: root, QUEUE_CONFIG: configFile, QUEUE_FOLDER: root },
    readEnvironment: () => {
      calls.environment++;
      return null;
    },
    logSecretRead: () => undefined,
  });
  return { decision: r.decision ?? null, calls };
}

describe('read-only commands: no git call, no agent types read, no decision', () => {
  const lines = [`${GIT} status`, `${GIT} diff`, `${GIT} log --oneline -3`, `${GIT} status && ${GIT} diff --stat`, 'ls -la'];
  it.each(lines)('a track agent: %s', (line) => {
    const r = decide(line, 'track');
    expect(r.decision).toBeNull();
    expect(r.calls.git).toEqual([]);
    expect(r.calls.types).toBe(0);
    expect(r.calls.environment).toBe(0);
  });
  it.each(lines)('the main session: %s', (line) => {
    const r = decide(line, 'main');
    expect(r.decision).toBeNull();
    expect(r.calls.git).toEqual([]);
  });
});

describe('red team: a disguised push is still stopped', () => {
  const disguised: [string, string][] = [
    ['git -c x=y push', `${GIT} -c x=y ${PUSH} origin main`],
    ['a push behind env vars', `FOO=1 BAR=2 ${GIT} ${PUSH} origin main`],
    ['a push behind env', `env FOO=1 ${GIT} ${PUSH} origin main`],
    ['a git alias in a compound', `${GIT} config alias.p ${PUSH} && ${GIT} p origin main`],
    ['a push after a read in a compound', `${GIT} status; ${GIT} ${PUSH} origin main`],
  ];
  it.each(disguised)('a track agent, Bash: %s', (_name, line) => {
    expect(decide(line, 'track').decision).toBe('deny');
  });
  it.each(disguised)('a track agent, PowerShell: %s', (_name, line) => {
    expect(decide(line, 'track', { tool: 'PowerShell' }).decision).toBe('deny');
  });
  it('a push in a PowerShell call operator and a git.exe path', () => {
    expect(decide(`& ${GIT} ${PUSH} origin main`, 'track', { tool: 'PowerShell' }).decision).toBe('deny');
    expect(decide(`& "C:\\Program Files\\Git\\cmd\\${GIT}.exe" ${PUSH} origin main`, 'track', { tool: 'PowerShell' }).decision).toBe('deny');
  });
  it('a reviewer agent is denied too', () => {
    expect(decide(`${GIT} -c x=y ${PUSH} origin main`, 'reviewer').decision).toBe('deny');
  });
  it('the main session: a disguised forced push is denied', () => {
    expect(decide(`${GIT} -c x=y ${PUSH} --force origin main`, 'main').decision).toBe('deny');
    expect(decide(`FOO=1 ${GIT} ${PUSH} -f origin main`, 'main').decision).toBe('deny');
    expect(decide(`${GIT} status && ${GIT} ${PUSH} origin +main`, 'main', { tool: 'PowerShell' }).decision).toBe('deny');
  });
});

describe('a rule that needs a git fact still gets it', () => {
  it("a track agent's ravenseat add reads the branch: denied off its own track branch, not on it", () => {
    const line = 'ravenseat add --file task.json';
    const off = decide(line, 'track', { branch: 'main' });
    expect(off.decision).toBe('deny');
    expect(off.calls.git.some((a) => a.includes('--abbrev-ref'))).toBe(true);
    expect(decide(line, 'track', { branch: 'queue/PG-LAZY' }).decision).toBeNull();
  });
  it('the time budget is still checked where the branch was read (HOLE-1), with no git call', () => {
    const r = decide(`${GIT} status`, 'track');
    expect(r.calls.budget).toEqual(['git rev-parse']);
    expect(r.calls.git).toEqual([]);
    expect(decide('ls -la', 'main').calls.budget).toEqual([]);
  });
  it('a reviewer agent reads the agent types once; a track agent never needs them', () => {
    expect(decide(`${GIT} status`, 'reviewer').calls.types).toBe(1);
    expect(decide(`${GIT} status`, 'track').calls.types).toBe(0);
  });
});
