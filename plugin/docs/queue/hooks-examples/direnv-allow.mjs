// direnv-allow 1.1.0: a sample user hook for worktree.created (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Runs in the new worktree (its working folder). When the worktree has an .envrc and direnv is installed, it runs
// `direnv allow .`, so the track's shell loads the same environment as your main checkout without a prompt.
// Read this first: `direnv allow` trusts the .envrc as it is, and direnv then runs it in every shell that enters the
// folder. So it allows only an .envrc that is byte for byte the one in your main checkout (the payload's projectRoot);
// any other waits for your own `direnv allow`. Enable the hook only when you trust that file. Without an .envrc, with
// a different one or without direnv it runs nothing and exits 0 with one line. A failed
// `direnv allow` gives exit 1: with "required": false that is one warning on the start line.
// Plain Node, no imports from Ravenseat: edit it freely.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Runs direnv with the arguments; its output goes to stderr so stdout stays one JSON line. The exit code, or null when direnv is missing. */
function direnv(args, cwd) {
  const r = spawnSync('direnv', args, { cwd, stdio: ['ignore', 2, 2], timeout: 20_000, windowsHide: true });
  if (r.error) return null;
  return r.status ?? 1;
}

/** The file's bytes, or null. */
const bytes = (f) => {
  try {
    return fs.readFileSync(f);
  } catch {
    return null;
  }
};

/**
 * The hook: checks for .envrc (byte for byte the main checkout's) and direnv, runs `direnv allow .`, prints one JSON line.
 * @param {{ input?: string, cwd?: string, run?: (args: string[], cwd: string) => number|null, out?: (line: string) => void }} o
 * @returns {number} the exit code
 */
export function main({ input = '', cwd = process.cwd(), run = direnv, out = (l) => process.stdout.write(`${l}\n`) } = {}) {
  const note = (text) => out(JSON.stringify({ note: text }));
  let root = null;
  try {
    root = JSON.parse(input)?.projectRoot ?? null;
  } catch {
    root = null;
  }
  const theirs = typeof root === 'string' && root ? bytes(path.join(root, '.envrc')) : null;
  const here = bytes(path.join(cwd, '.envrc'));
  if (!here) {
    const copy = 'but your main folder has one: when git ignores it, add ".envrc" to worktree.copyFiles in queue.config.json and it is copied';
    note(`direnv-allow: no .envrc in the new worktree${theirs ? `, ${copy}` : ''}; nothing run`);
    return 0;
  }
  // Only the .envrc you already run in your main checkout is allowed: one that differs waits for your own `direnv allow`.
  if (!theirs || !here.equals(theirs)) {
    note('direnv-allow: the .envrc differs from the main checkout (or that has none); nothing run');
    return 0;
  }
  if (run(['version'], cwd) === null) {
    note('direnv-allow: direnv is not installed; nothing run');
    return 0;
  }
  const code = run(['allow', '.'], cwd);
  if (code === 0) {
    note('direnv-allow: allowed the .envrc in the new worktree');
    return 0;
  }
  note(`direnv-allow: direnv allow failed (exit ${code ?? 'unknown'})`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => (process.exitCode = main({ input })));
}
