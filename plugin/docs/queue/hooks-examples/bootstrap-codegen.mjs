// bootstrap-codegen 1.2.0: a sample user hook for worktree.created (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Runs in the new worktree (its working folder) and generates the code a fresh checkout lacks, but only for what the
// project's package.json or lockfile shows: prisma generate, graphql-codegen, the first package.json script with "openapi" in
// its name, and the scripts named codegen and generate. They run with the package manager the lockfile shows, and no tool is
// downloaded. A script runs only when every command in it is in GENERATORS below, or runs another script that is so. Any
// other is named in the note and not run: it could write to a database, or to files that other worktrees use too.
//
// Prisma writes its client in node_modules unless the schema gives an output folder. Ravenseat links node_modules into each
// worktree, so two tasks would overwrite each other's client: then prisma generate is not run, by itself or by a script, and
// the note says why (sharedClient).
//
// Without anything to run it exits 0 with one line. A tool that fails gives exit 1: with "required": false that is one
// warning on the start line. Codegen can take a while: enable writes "timeoutSec": 300 in the hook entry.
// Plain Node, no imports from Ravenseat: edit it freely.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TOOLS = [
  { pkg: 'prisma', label: 'prisma generate', args: ['prisma', 'generate'] },
  { pkg: '@graphql-codegen/cli', label: 'graphql-codegen', args: ['graphql-codegen'] },
];
// pnpm 11 can install before it runs something, which would write in the node_modules that is linked here.
const PNPM = ['pnpm', '--config.verify-deps-before-run=false'];
/** Each package manager: its lockfiles, and how it starts a tool from node_modules/.bin and a script. npm is the default. */
const MANAGERS = [
  { name: 'pnpm', locks: ['pnpm-lock.yaml'], tool: [...PNPM, 'exec'], script: [...PNPM, 'run'] },
  { name: 'yarn', locks: ['yarn.lock'], tool: ['yarn', 'run'], script: ['yarn', 'run'] },
  { name: 'bun', locks: ['bun.lock', 'bun.lockb'], tool: ['bun', 'run'], script: ['bun', 'run'] },
  { name: 'npm', locks: ['package-lock.json', 'npm-shrinkwrap.json'], tool: ['npx', '--no'], script: ['npm', 'run'] },
];
const NPM = MANAGERS[3];
/**
 * The commands a script may hold, each with the options it may have. They write files in the project and end by themselves.
 * Add one of your own only when it is safe to run in every new worktree. Left out: an option that watches, and --schema of
 * prisma, since sharedClient reads the schema Prisma finds by itself.
 */
const GENERATORS = {
  'prisma generate': ['--no-hints', '--no-engine'],
  'graphql-codegen': ['--config', '-c'],
  orval: ['--config', '-c', '--input', '-i', '--output', '-o'],
  'openapi-typescript': ['--output', '-o'],
  'openapi-ts': ['--input', '-i', '--output', '-o', '--file', '-f'],
  'swagger-typescript-api generate': ['--path', '-p', '--output', '-o', '--name', '-n'],
  'kubb generate': ['--config', '-c'],
  'buf generate': ['--template'],
  'panda codegen': [],
  'tsr generate': [],
};
/** A word without anything the shell acts on. */
const PLAIN = /^[\w@.:/=,+-]+$/;
/** A path that leaves the project, or goes in the node_modules other worktrees use. */
const OUTSIDE = /(^|[=/:])(\.\.|node_modules)(\/|$)|(^|=)(\/|\w:)/i;
const UNKNOWN = "not only known generators: see GENERATORS in this hook's file";
const SAME_NAME = 'package.json has a script of that name, which would run too';
const SHARED ='Prisma would write its client in the node_modules that worktrees share: give each schema generator an output folder';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when the lockfile text names the package (npm: "node_modules/<pkg>"; pnpm, yarn, bun: <pkg>@). */
function lockShows(pkg, lockText) {
  if (!lockText) return false;
  return lockText.includes(`node_modules/${pkg}"`) || new RegExp(`(^|[\\s'"/])${escapeRe(pkg)}@`, 'm').test(lockText);
}

/** The name in GENERATORS of the command with these words, or undefined when it is none, or has an option or a path that is not allowed. */
function generatorOf(words) {
  return Object.keys(GENERATORS).find((name) => {
    const start = name.split(' ');
    const rest = words.slice(start.length);
    return start.every((w, i) => words[i] === w) && rest.every((w) => PLAIN.test(w) && !OUTSIDE.test(w) && (!w.startsWith('-') || GENERATORS[name].includes(w.split('=')[0])));
  });
}

/**
 * What a script runs, with those npm runs before and after it: { scripts, tools }, names of both, or null when a command in
 * it is not a known generator. above: the scripts that led here; one that runs itself never ends.
 */
function contentsOf(scripts, name, above = []) {
  if (!Object.hasOwn(scripts, name) || above.includes(name)) return null;
  const all = { scripts: [name], tools: [] };
  for (const part of [`pre${name}`, name, `post${name}`].filter((n) => Object.hasOwn(scripts, n))) {
    for (const command of String(scripts[part]).split('&&')) {
      const words = command.trim().split(/ +/);
      if (words.length === 3 && /^(npm|pnpm|yarn|bun)$/.test(words[0]) && words[1] === 'run') {
        const inner = contentsOf(scripts, words[2], [...above, name]);
        if (!inner) return null;
        all.scripts.push(...inner.scripts);
        all.tools.push(...inner.tools);
      } else {
        const tool = generatorOf(words);
        if (!tool) return null;
        all.tools.push(tool);
      }
    }
  }
  return all;
}

/**
 * What the project has to run: [{ label, cmd, skip? }], in a fixed order; empty when it shows no known tool. skip: why it is
 * not run. shared: the Prisma client would land in a node_modules other worktrees use too (sharedClient).
 */
export function planFor(pkg, lockText = '', { manager = NPM, shared = false } = {}) {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const scripts = pkg?.scripts ?? {};
  const names = Object.keys(scripts);
  const openapi = names.find((name) => /openapi/i.test(name) && /^\w[\w:.-]*$/.test(name));
  const chosen = [...new Set([openapi, ...['codegen', 'generate'].filter((n) => names.includes(n))])].filter(Boolean);
  const tools = TOOLS.filter((t) => t.pkg in deps || lockShows(t.pkg, lockText));
  const found = chosen.map((name) => {
    const holds = contentsOf(scripts, name);
    const skip = !holds ? UNKNOWN : shared && holds.tools.includes('prisma generate') ? SHARED : null;
    return { name, holds, skip };
  });
  const running = found.filter((s) => !s.skip);
  // yarn run and bun run take a script before a tool of the same name, and run those before and after it too.
  const isHidden = (tool) => manager.tool.includes('run') && [tool, `pre${tool}`, `post${tool}`].some((n) => Object.hasOwn(scripts, n));
  const own = tools
    .filter((t) => !running.some((s) => s.holds.tools.includes(t.label)))
    .map((t) => {
      const skip = shared && t.pkg === 'prisma' ? SHARED : isHidden(t.args[0]) ? SAME_NAME : null;
      return { label: t.label, cmd: [...manager.tool, ...t.args], ...(skip ? { skip } : {}) };
    });
  const steps = found
    // One that another of them runs is not run twice.
    .filter((s) => !running.some((other) => other !== s && other.holds.scripts.includes(s.name)))
    .map((s) => ({ label: `${manager.name} run ${s.name}`, cmd: [...manager.script, s.name], ...(s.skip ? { skip: s.skip } : {}) }));
  return [...own, ...steps];
}

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const realPath = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** Is p in the folder root once links are followed? A path that is not there yet counts as its nearest folder that is. */
function isInside(root, p) {
  let at = path.resolve(p);
  while (!realPath(at) && path.dirname(at) !== at) at = path.dirname(at);
  const rel = path.relative(realPath(root) ?? root, realPath(at) ?? at);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** The .prisma files of the project, or [] when it cannot be told which they are. */
function schemaFiles(cwd, pkg) {
  const config = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((x) => readText(path.join(cwd, `prisma.config.${x}`))).find((t) => t !== null) ?? '';
  const named = /\bschema\s*:\s*(['"`])([^'"`$]+)\1/.exec(config)?.[2];
  if (!named && /\bschema\b/.test(config)) return [];
  const set = named ?? pkg?.prisma?.schema;
  for (const p of set ? [set] : ['schema.prisma', 'prisma/schema.prisma', 'prisma/schema']) {
    const at = path.resolve(cwd, String(p));
    if (readText(at) !== null) return [at];
    try {
      const inside = fs.readdirSync(at, { recursive: true }).map(String);
      return inside.filter((f) => f.endsWith('.prisma')).map((f) => path.join(at, f));
    } catch {
      // not this one
    }
  }
  return [];
}

/** True when every generator in the schema writes in a folder of this worktree. */
function hasOwnOutput(cwd, files) {
  const outputs = files.flatMap((file) =>
    [...(readText(file) ?? '').matchAll(/^\s*generator\s+\w+\s*\{([^}]*)\}/gm)].map((g) => {
      const output = /^\s*output\s*=\s*"([^"]+)"/m.exec(g[1])?.[1];
      return output ? path.resolve(path.dirname(file), output) : null;
    }),
  );
  return outputs.length > 0 && outputs.every((p) => p !== null && isInside(cwd, p));
}

/**
 * Would `prisma generate` write its client outside this worktree? Prisma writes beside the @prisma/client it finds from the
 * schema, following links. When it cannot be told where the generators write, a node_modules outside is taken as the place.
 */
export function sharedClient(cwd, pkg) {
  const files = schemaFiles(cwd, pkg);
  if (hasOwnOutput(cwd, files)) return false;
  for (const from of new Set([cwd, ...files.map((f) => path.dirname(f))])) {
    for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
      const client = path.join(dir, 'node_modules', '@prisma', 'client');
      if (realPath(client)) {
        if (!isInside(cwd, client)) return true;
        break;
      }
      if (path.dirname(dir) === dir) break;
    }
  }
  return !isInside(cwd, path.join(cwd, 'node_modules'));
}

/** The last line of an output that says what went wrong, in one line of at most 200 characters, without a password or a query. */
export function lastError(...outputs) {
  const noise = /^(npm (err!|error|warn|notice)|\W*ELIFECYCLE|error Command failed|info Visit|error: script |Prisma CLI Version|Node\.js v)/i;
  for (const text of outputs) {
    const lines = String(text ?? '')
      .replace(/\u001b\[[\d;?]*[A-Za-z]/g, '')
      .split(/[\r\n]+/)
      .map((l) => l.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim())
      .filter((l) => /\p{L}/u.test(l));
    const last = lines.filter((l) => !noise.test(l)).at(-1) ?? lines.at(-1);
    if (last) {
      return last
        .slice(0, 2000)
        .replace(/([\w+.-]+:\/\/)[^\s/?#]*@/g, '$1')
        // An @ that is left is in the query, or ends a password with a / or ? in it: which one cannot be told.
        .replace(/([\w+.-]+:\/\/)\S*@\S*/g, '$1[hidden]')
        .replace(/\?\S+/g, '')
        .slice(0, 200);
    }
  }
  return '';
}

/** Runs one command in cwd; its output goes to stderr so stdout stays one JSON line. Returns { code, error }. */
function runCommand(cmd, cwd) {
  // npx, npm, pnpm and yarn are .cmd files on Windows, which only start through a shell; the arguments are fixed above.
  const r = spawnSync(cmd[0], cmd.slice(1), {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
    windowsHide: true,
    // Neither Prisma nor corepack may fetch what is missing.
    env: { ...process.env, PRISMA_GENERATE_SKIP_AUTOINSTALL: '1', COREPACK_ENABLE_NETWORK: '0' },
  });
  process.stderr.write(`${r.stdout ?? ''}${r.stderr ?? ''}`);
  if (r.error) return { code: r.status ?? 1, error: `${cmd[0]} could not run (${r.error.code ?? 'error'})` };
  return { code: r.status ?? 1, error: lastError(r.stderr, r.stdout) };
}

/**
 * The hook: reads package.json and the lockfile in cwd, runs the plan, prints one JSON line.
 * @param {{ cwd?: string, run?: (cmd: string[], cwd: string) => number | { code: number, error?: string }, out?: (line: string) => void }} o
 * @returns {number} the exit code
 */
export function main({ cwd = process.cwd(), run = runCommand, out = (l) => process.stdout.write(`${l}\n`) } = {}) {
  const say = (text) => out(JSON.stringify({ note: `bootstrap-codegen: ${text}` }));
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  } catch {
    say('no package.json here; nothing run');
    return 0;
  }
  const manager = MANAGERS.find((m) => m.locks.some((f) => fs.existsSync(path.join(cwd, f)))) ?? NPM;
  const lockText = MANAGERS.flatMap((m) => m.locks).map((f) => readText(path.join(cwd, f)) ?? '').join('\n');
  const plan = planFor(pkg, lockText, { manager, shared: sharedClient(cwd, pkg) });
  if (!plan.length) {
    say('no known codegen tool in package.json or the lockfile; nothing run');
    return 0;
  }
  const [ran, failed] = [[], []];
  // Each reason once, with all it holds for: Ravenseat shows the first 300 characters of a note.
  const reasons = [...new Set(plan.map((step) => step.skip).filter(Boolean))];
  const skipped = reasons.map((why) => `not run: ${plan.filter((step) => step.skip === why).map((step) => step.label).join(', ')} (${why})`);
  for (const step of plan.filter((s) => !s.skip)) {
    const r = run(step.cmd, cwd);
    const { code, error } = typeof r === 'number' ? { code: r } : r;
    if (code === 0) ran.push(step.label);
    else failed.push(`${step.label} (exit ${code}${error ? `: ${error}` : ''})`);
  }
  say([failed.length && `failed: ${failed.join(', ')}`, ran.length && `ran ${ran.join(', ')}`, ...skipped].filter(Boolean).join('; '));
  return failed.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = main();
