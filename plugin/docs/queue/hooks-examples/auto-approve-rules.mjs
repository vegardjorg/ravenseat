// auto-approve-rules: a sample user hook for before.merge with a power (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Approves a small, low-risk task: class K, at most MAX_FILES files and MAX_LINES changed lines, and EVERY changed file
// on the allow list below (a docs file or a test file). It answers { "approve": true }, which passes the task's review
// hold and open merge holds. Anything else gets a note and no approval: the task waits for you as before.
// The rules fail closed: a file the allow list does not name, a protected path, a guard or hook file, a folder or
// file whose name starts with a dot, a config or protectedPaths entry it cannot find or read, or an unknown size all
// mean no approval.
// A TEST FILE IS CODE: TEST_NAME approves any *.test.* or *.spec.* file in any folder (src/x.test.mjs, a.test.sh), and
// your test gate and CI run that code, often with their secrets. Narrow TEST_NAME (for example to your tests/ folder and
// your test extensions) unless an agent's test file may run there unreviewed.
//
// IT ONLY WORKS WHERE YOU GRANTED THE POWER. `ravenseat hooks enable auto-approve-rules` wires it without one; add
// "may": ["approve"] to its entry under hooks.before.merge in queue.config.json yourself, for example
//   { "cmd": ["node", ".ravenseat/hooks/auto-approve-rules.mjs"], "required": false, "may": ["approve"] }
// Without it the queue logs one "power-refused" row and nothing changes. Every approval is recorded as
// hook:auto-approve-rules, never as you. It never blocks, pushes or changes a file, and on any doubt it does not approve.
// Plain Node, no imports from Ravenseat: edit the rules below freely.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// ---- The rules: edit these ----------------------------------------------------------------------------------------
const CLASSES = ['K']; // task classes that may be approved
const MAX_FILES = 10; // at most this many changed files
const MAX_LINES = 200; // at most this many added plus deleted lines
const DOC_DIRS = ['docs/']; // a docs file: a DOC_EXT file in one of these folders ...
const DOC_EXT = /\.(md|mdx|txt|rst)$/i;
const TOP_DOCS = /^(readme|changelog)([.-][^/]*)?$/i; // ... or a README* or CHANGELOG* in the project root
const TEST_NAME = /\.(test|spec)\.[a-z0-9]+$/i; // a test file: *.test.* or *.spec.* (a test helper is not)
// Never approved, whatever the rules above say: Ravenseat's default protectedPaths, its stop floor and the merge guard's
// extra stop names, as of this version (the test suite keeps this list equal to lib/queueConfig.js and
// lib/mergeGuard.js). The project's own protectedPaths in queue.config.json (or QUEUE_CONFIG, or
// .ravenseat/queue.config.json) are added on top. Same rules as the merge guard: "dir/" from the root, a bare name
// in any folder, "a/b" exact, * and ? as globs, compared in lower case.
const PROTECTED = [
  '.claude/', '**/.claude/', '.claude-plugin/', '.githooks/', '.husky/', 'lefthook.yml', '.lefthook.yml',
  'lefthook-local.yml', 'CLAUDE.md', 'CLAUDE.local.md', 'CLAUDE.queue.md', 'queue.config.json', 'settings.queue.json',
  'scripts/orchestrator/', 'GEMINI.md', '.gemini/', '**/.gemini/', '.ravenseat/', '.github/', '.vscode/', '.mcp.json',
  'AGENTS.md', '.agents/', '**/.agents/', '.cursor/', '**/.cursor/', '.codex/', '.github/copilot-instructions.md',
  'opencode.json', 'opencode.jsonc', '.opencode/', '.grok/',
  '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', '.gitattributes', 'eslint-rules/', 'plugin/scripts/orchestrator/',
  'plugin/hooks/', 'plugin/agents/', 'plugin/skills/', 'plugin/.claude-plugin/', 'docs/queue/catalog/',
  '.ravenseat/queue/catalog/', 'docs/queue/briefs/', '.ravenseat/queue/briefs/', 'package.json', 'package-lock.json',
  'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'poetry.lock', 'uv.lock',
  'Pipfile.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock', 'requirements*.txt', 'go.mod', 'Gemfile',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'vitest.config.*', 'vitest.workspace.*',
  'jest.config.*', 'playwright.config.*', 'cypress.config.*', 'karma.conf.*', '.mocharc*', 'tsconfig*.json',
  '.eslintrc*', 'eslint.config.*', 'biome.json*', 'pytest.ini', 'tox.ini', 'setup.cfg', 'conftest.py', 'pyproject.toml',
  'mypy.ini', '.coveragerc', '.flake8', '.golangci.*', 'Cargo.toml', 'Makefile', 'Justfile', 'justfile',
  '.pre-commit-config.yaml', 'phpunit.xml*', '.rspec',
  // The extra stop names of the merge guard (lib/mergeGuard.js MERGE_STOP_EXTRA): CI, package manager and git hook configs.
  '.github/workflows/', '.github/actions/', 'bunfig.toml', '.pre-commit-config.yml', 'lefthook.*', '.lefthook.*',
  'lefthook-local.*', '.lefthook-local.*', '.config/lefthook.*', '.config/lefthook-local.*', '.simple-git-hooks.*',
  'simple-git-hooks.*', '.lefthook/', '.lefthook-local/', '.huskyrc', '.huskyrc.*', 'husky.config.*', '.overcommit.yml',
  'captainhook.json',
];
const GUARD = /(guard|hook|agent|skill|rule|instruction|steering|prompt)/i; // a path naming one of these: never approved
// -------------------------------------------------------------------------------------------------------------------

const norm = (p) => String(p).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');

/** A protectedPaths glob as a regular expression (** any folders, * and ? within one name), lower case. */
function globRe(g) {
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        r += '(?:.*/)?';
        i++;
      } else r += '.*';
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // A glob that ends in "/" is a folder: everything under it counts.
  return new RegExp(`^${r}${g.endsWith('/') ? '.*' : ''}$`, 'i');
}

/** True when the path matches an entry (the merge guard's rules; a glob without "/" also tries the file name). */
export function isProtected(file, list = PROTECTED) {
  const s = norm(file).toLowerCase();
  const name = s.split('/').pop();
  return list.some((raw) => {
    const b = norm(raw).toLowerCase();
    if (!b) return false;
    if (/[*?]/.test(b)) return globRe(b).test(s) || (!b.includes('/') && globRe(b).test(name));
    if (b.endsWith('/')) return s.startsWith(b);
    if (!b.includes('/')) return name === b;
    return s === b;
  });
}

/** Is the file on the allow list (a docs file or a test file)? Fails closed on anything else. */
export function allowed(file) {
  const s = norm(file);
  const parts = s.split('/');
  if (!s || parts.some((p) => p === '' || p.startsWith('.') || p === 'node_modules')) return false;
  const name = parts[parts.length - 1];
  if (TEST_NAME.test(name)) return true;
  if (parts.length === 1 && TOP_DOCS.test(name) && (DOC_EXT.test(name) || !name.includes('.'))) return true;
  return DOC_EXT.test(name) && DOC_DIRS.some((d) => s.toLowerCase().startsWith(d.toLowerCase()));
}

/**
 * The answer for a task: { approve: true, note } or { note } with the first reason it is not approved.
 * @param {{ class?: string, files?: string[] }} task the payload's task
 * @param {{ lines: number|null, protectedPaths?: unknown[] }} o lines: added plus deleted lines (null when unknown)
 */
export function answerFor(task, { lines, protectedPaths = [] } = {}) {
  const no = (why) => ({ note: `auto-approve-rules: not approved, ${why}` });
  const files = Array.isArray(task?.files) ? task.files : [];
  if (!CLASSES.includes(task?.class)) return no(`class ${String(task?.class ?? 'unknown').slice(0, 10)} is not ${CLASSES.join('/')}`);
  if (!files.length) return no('the payload names no changed files');
  if (files.some((f) => typeof f !== 'string')) return no('the payload has a file that is not a path');
  if (files.length > MAX_FILES) return no(`${files.length} files (more than ${MAX_FILES})`);
  if (!Array.isArray(protectedPaths) || protectedPaths.some((p) => typeof p !== 'string'))
    return no('the project protectedPaths could not be read');
  const list = [...PROTECTED, ...protectedPaths];
  const guarded = files.find((f) => isProtected(f, list) || GUARD.test(f));
  if (guarded) return no(`${guarded.slice(0, 120)} is a protected path or guard file`);
  const other = files.find((f) => !allowed(f));
  if (other) return no(`${other.slice(0, 120)} is not on the docs or test allow list`);
  if (!Number.isInteger(lines)) return no('the size of the change is unknown');
  if (lines > MAX_LINES) return no(`${lines} changed lines (more than ${MAX_LINES})`);
  return { approve: true, note: `auto-approve-rules: approved, ${files.length} docs/test file(s), ${lines} lines` };
}

/** Added plus deleted lines from `git diff --numstat` text (a binary file counts as unknown: null). */
export function linesOf(numstat) {
  let sum = 0;
  for (const row of String(numstat).split(/\r?\n/).filter(Boolean)) {
    const [a, d] = row.split('\t');
    if (!/^\d+$/.test(a) || !/^\d+$/.test(d)) return null;
    sum += Number(a) + Number(d);
  }
  return sum;
}

/**
 * The project's queue.config.json, found the way Ravenseat finds it (lib/queueConfig.js configFile): QUEUE_CONFIG
 * when set (relative to the project root), else <root>/queue.config.json, else <root>/.ravenseat/queue.config.json
 * (the opt-in folder layout; with both, the root one wins). Null when there is none.
 */
export function configPath(root, env = process.env) {
  const own = typeof env?.QUEUE_CONFIG === 'string' && env.QUEUE_CONFIG !== '' ? env.QUEUE_CONFIG : null;
  if (own) return path.resolve(root, own);
  for (const file of [path.join(root, 'queue.config.json'), path.join(root, '.ravenseat', 'queue.config.json')])
    if (fs.existsSync(file)) return file;
  return null;
}

/**
 * The project's own protectedPaths (the list, or the { add } list); null when the config cannot be found or read
 * (then nothing is approved: the hook runs from that config, so a missing one means it looked in the wrong place).
 */
export function projectProtected(root, env = process.env) {
  const file = configPath(root, env);
  if (!file) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const cfg = JSON.parse(text.replace(new RegExp('^\\uFEFF'), ''));
    const p = cfg?.protectedPaths;
    if (p === undefined) return [];
    if (Array.isArray(p)) return p;
    if (p && typeof p === 'object' && !Array.isArray(p)) return p.add === undefined ? [] : Array.isArray(p.add) ? p.add : null;
    return null;
  } catch {
    return null;
  }
}

/** The default git call: stdout text. */
function gitText(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true });
}

/**
 * The hook on one payload text: the answer object. Never throws.
 * @param {{ input: string, git?: (args: string[], cwd: string) => string, cwd?: string, env?: object }} o
 */
export function run({ input, git = gitText, cwd = process.cwd(), env = process.env }) {
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return { note: 'auto-approve-rules: stdin was not one JSON object, not approved' };
  }
  const root = e?.projectRoot || cwd;
  const branch = e?.task?.branch;
  const base = e?.baseBranch;
  const ref = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');
  let lines = null;
  if (ref(branch) && ref(base)) {
    try {
      lines = linesOf(git(['diff', '--numstat', '--no-color', `${base}...${branch}`], root));
    } catch {
      lines = null; // unknown size: never approved
    }
  }
  try {
    return answerFor(e?.task, { lines, protectedPaths: projectProtected(root, env) });
  } catch {
    // A field of the wrong type (a projectRoot that is no text): never approved, and the hook still answers.
    return { note: 'auto-approve-rules: the payload could not be checked, not approved' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => process.stdout.write(`${JSON.stringify(run({ input }))}\n`));
}
