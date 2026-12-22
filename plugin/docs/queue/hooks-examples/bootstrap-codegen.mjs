// bootstrap-codegen: a sample user hook for worktree.created (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Runs in the new worktree (its working folder) and generates the code a fresh checkout lacks, but only for a tool the
// project's package.json or lockfile shows: prisma generate, drizzle-kit generate, graphql-codegen, or the first
// package.json script with "openapi" in its name. Tools run through `npx --no`, so nothing is downloaded. Without a
// known tool it runs nothing and exits 0 with one line. A tool that fails gives exit 1: with "required": false that is
// one warning on the start line. Codegen can take a while: raise "timeoutSec" in the hook entry when 30 s is too short.
// Plain Node, no imports from Ravenseat: edit it freely.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TOOLS = [
  { pkg: 'prisma', label: 'prisma generate', cmd: ['npx', '--no', 'prisma', 'generate'] },
  { pkg: 'drizzle-kit', label: 'drizzle-kit generate', cmd: ['npx', '--no', 'drizzle-kit', 'generate'] },
  { pkg: '@graphql-codegen/cli', label: 'graphql-codegen', cmd: ['npx', '--no', 'graphql-codegen'] },
];
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the lockfile text names the package (npm: "node_modules/<pkg>"; pnpm, yarn, bun: <pkg>@). */
function lockShows(pkg, lockText) {
  if (!lockText) return false;
  return lockText.includes(`node_modules/${pkg}"`) || new RegExp(`(^|[\\s'"/])${escapeRe(pkg)}@`, 'm').test(lockText);
}

/** What to run: [{ label, cmd }], in a fixed order; empty when the project shows no known tool. */
export function planFor(pkg, lockText = '') {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const plan = TOOLS.filter((t) => t.pkg in deps || lockShows(t.pkg, lockText)).map(({ label, cmd }) => ({ label, cmd }));
  const script = Object.keys(pkg?.scripts ?? {}).find((name) => /openapi/i.test(name) && /^[\w:.-]+$/.test(name));
  if (script) plan.push({ label: `npm run ${script}`, cmd: ['npm', 'run', script] });
  return plan;
}

/** Runs one command in cwd; its output goes to stderr so stdout stays one JSON line. Returns the exit code. */
function runCommand(cmd, cwd) {
  // npx and npm are .cmd files on Windows, which only start through a shell; the arguments are fixed above.
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd, stdio: ['ignore', 2, 2], shell: process.platform === 'win32', windowsHide: true });
  return r.status ?? 1;
}

/**
 * The hook: reads package.json and the lockfile in cwd, runs the plan, prints one JSON line.
 * @returns {number} the exit code
 */
export function main({ cwd = process.cwd(), run = runCommand, out = (l) => process.stdout.write(`${l}\n`) } = {}) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  } catch {
    out(JSON.stringify({ note: 'bootstrap-codegen: no package.json here; nothing run' }));
    return 0;
  }
  let lockText = '';
  for (const f of LOCKFILES) {
    try {
      lockText += fs.readFileSync(path.join(cwd, f), 'utf8');
    } catch {
      // no such lockfile
    }
  }
  const plan = planFor(pkg, lockText);
  if (!plan.length) {
    out(JSON.stringify({ note: 'bootstrap-codegen: no known codegen tool in package.json or the lockfile; nothing run' }));
    return 0;
  }
  const failed = [];
  for (const step of plan) {
    const code = run(step.cmd, cwd);
    if (code !== 0) failed.push(`${step.label} (exit ${code})`);
  }
  const ran = plan.map((s) => s.label).join(', ');
  out(JSON.stringify({ note: failed.length ? `bootstrap-codegen: failed: ${failed.join(', ')}` : `bootstrap-codegen: ran ${ran}` }));
  return failed.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main();
