// =============================================================
// gitQuietEnvCli.test.ts: background git calls in cli/ never open a login window (FIX-GCM-PROMPT-1).
// - cli/cloudParts.mjs gitRemote: the env handed to spawnSync carries GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never
//   (spawnSync mocked; nothing is started);
// - cli/merge/afterMerge.mjs deleteCloudBranch: its `git push --delete` builds the env with lib/gitSync.js quietGitEnv;
// - every line in cli/ that sets GIT_TERMINAL_PROMPT also sets GCM_INTERACTIVE (a grep over the source).
// Pure: reads source files, no process.
// =============================================================
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ORCH = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const CLI_DIR = path.join(ORCH, 'cli');

const spy = vi.hoisted(() => ({ capture: false, calls: [] as unknown[][] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawnSync = (...args: unknown[]) => {
    if (!spy.capture) return (actual.spawnSync as (...x: unknown[]) => unknown)(...args);
    spy.calls.push(args);
    return { status: 0, stdout: 'ok\n', stderr: '' };
  };
  return { ...actual, default: { ...actual, spawnSync }, spawnSync };
});

/** The non-comment lines of `text` that set GIT_TERMINAL_PROMPT without GCM_INTERACTIVE on the same line. */
function promptWithoutGcm(text: string): string[] {
  return text
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .filter((l) => l.includes('GIT_TERMINAL_PROMPT') && !l.includes('GCM_INTERACTIVE'));
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(mjs|js|cjs)$/.test(e.name) ? [p] : [];
  });
}

describe('cloudParts gitRemote env (FIX-GCM-PROMPT-1)', () => {
  it('passes GIT_TERMINAL_PROMPT=0 and GCM_INTERACTIVE=never to git', async () => {
    const { gitRemote } = await import(path.join(CLI_DIR, 'cloudParts.mjs'));
    spy.capture = true;
    try {
      expect(gitRemote(['ls-remote', 'origin'])).toBe('ok');
    } finally {
      spy.capture = false;
    }
    expect(spy.calls).toHaveLength(1);
    const [cmd, , opts] = spy.calls[0] as [string, string[], { env: Record<string, string> }];
    expect(cmd).toBe('git');
    expect(opts.env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(opts.env.GCM_INTERACTIVE).toBe('never');
  });
});

describe('afterMerge deleteCloudBranch env (FIX-GCM-PROMPT-1)', () => {
  it('the git push --delete call builds its env with quietGitEnv, which sets both keys', () => {
    const src = fs.readFileSync(path.join(CLI_DIR, 'merge', 'afterMerge.mjs'), 'utf8');
    const start = src.indexOf('function deleteCloudBranch(');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start, src.indexOf('\n}\n', start));
    expect(body).toContain("'--delete'");
    expect(body).toMatch(/env:\s*require\('\.\/lib\/gitSync\.js'\)\.quietGitEnv\(process\.env\)/);
    const { quietGitEnv } = createRequire(import.meta.url)(path.join(ORCH, 'lib', 'gitSync.js'));
    const env = quietGitEnv({ PATH: 'x' });
    expect(env).toMatchObject({ PATH: 'x', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' });
  });
});

describe('cli/: no GIT_TERMINAL_PROMPT without GCM_INTERACTIVE (FIX-GCM-PROMPT-1)', () => {
  it('the check catches a line with the prompt key alone, and passes one with both', () => {
    expect(promptWithoutGcm("env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },")).toHaveLength(1);
    expect(promptWithoutGcm("const Q = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };")).toHaveLength(0);
    expect(promptWithoutGcm('// GIT_TERMINAL_PROMPT=0 alone in a comment')).toHaveLength(0);
  });

  it('no source file under cli/ sets GIT_TERMINAL_PROMPT without GCM_INTERACTIVE', () => {
    const files = sourceFiles(CLI_DIR);
    expect(files.length).toBeGreaterThan(10);
    const bad = files.flatMap((f) =>
      promptWithoutGcm(fs.readFileSync(f, 'utf8')).map((l) => `${path.relative(ORCH, f)}: ${l.trim()}`),
    );
    expect(bad).toEqual([]);
  });
});
