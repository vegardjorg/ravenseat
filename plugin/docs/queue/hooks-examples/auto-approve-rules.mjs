// auto-approve-rules: a sample user hook for before.merge with a power (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Approves a small, low-risk task: class K, every changed file a docs or test file, no protected path and no guard
// file, and at most MAX_FILES files and MAX_LINES changed lines. It answers { "approve": true }, which passes the task's
// review hold and open merge holds. Anything else gets a note and no approval: the task waits for you as before.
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
const DOCS = /\.(md|mdx|txt|rst|adoc)$|(^|\/)docs?\//i; // a docs file
const TESTS = /(^|\/)(__tests__|tests?|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/i; // a test file
// Never approved, whatever the rules above say: agent, CI and editor setup, hooks, instructions, package files. The
// project's own protectedPaths in queue.config.json are added to this list. A folder ends in "/" and matches at any depth.
const PROTECTED = [
  '.claude/', '.claude-plugin/', '.github/', '.githooks/', '.husky/', '.vscode/', '.cursor/', '.codex/', '.gemini/',
  '.agents/', '.ravenseat/', 'scripts/orchestrator/', 'CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'GEMINI.md',
  'queue.config.json', 'package.json', '.mcp.json', '.npmrc', '.gitattributes', 'lefthook.yml',
];
const GUARD = /(^|\/)[^/]*(guard|hook)[^/]*(\/|$)/i; // a file or folder named like a guard or hook
// -------------------------------------------------------------------------------------------------------------------

/** True when the path is protected: a folder entry ("x/") anywhere in it, or the exact path or file name. */
export function isProtected(file, list = PROTECTED) {
  const f = String(file).replace(/\\/g, '/').replace(/^\.\//, '');
  const base = f.split('/').pop();
  return list.some((raw) => {
    const p = String(raw).replace(/\\/g, '/').replace(/^\*\*\//, '').replace(/^\.\//, '');
    if (!p) return false;
    if (p.endsWith('/')) return f.startsWith(p) || f.includes(`/${p}`);
    return f === p || base === p;
  });
}

/**
 * The answer for a task: { approve: true, note } or { note } with the first reason it is not approved.
 * @param {{ class?: string, files?: string[] }} task the payload's task
 * @param {{ lines: number|null, protectedPaths?: string[] }} o lines: added plus deleted lines (null when unknown)
 */
export function answerFor(task, { lines, protectedPaths = [] } = {}) {
  const no = (why) => ({ note: `auto-approve-rules: not approved, ${why}` });
  const files = Array.isArray(task?.files) ? task.files.filter((f) => typeof f === 'string') : [];
  if (!CLASSES.includes(task?.class)) return no(`class ${String(task?.class ?? 'unknown').slice(0, 10)} is not ${CLASSES.join('/')}`);
  if (!files.length) return no('the payload names no changed files');
  if (files.length > MAX_FILES) return no(`${files.length} files (more than ${MAX_FILES})`);
  const list = [...PROTECTED, ...protectedPaths.filter((p) => typeof p === 'string')];
  const guarded = files.find((f) => isProtected(f, list) || GUARD.test(f));
  if (guarded) return no(`${guarded.slice(0, 120)} is a protected path or guard file`);
  const other = files.find((f) => !DOCS.test(f) && !TESTS.test(f));
  if (other) return no(`${other.slice(0, 120)} is not a docs or test file`);
  if (!Number.isInteger(lines)) return no('the size of the change is unknown');
  if (lines > MAX_LINES) return no(`${lines} changed lines (more than ${MAX_LINES})`);
  return { approve: true, note: `auto-approve-rules: approved, ${files.length} docs/test file(s), ${lines} lines` };
}

/** Added plus deleted lines from `git diff --numstat` text (a binary file counts as too big: null). */
export function linesOf(numstat) {
  let sum = 0;
  for (const row of String(numstat).split(/\r?\n/).filter(Boolean)) {
    const [a, d] = row.split('\t');
    if (!/^\d+$/.test(a) || !/^\d+$/.test(d)) return null;
    sum += Number(a) + Number(d);
  }
  return sum;
}

/** The project's own protectedPaths when queue.config.json has them as a list (any problem: none). */
function projectProtected(root) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8'));
    if (Array.isArray(cfg.protectedPaths)) return cfg.protectedPaths;
    if (Array.isArray(cfg.protectedPaths?.add)) return cfg.protectedPaths.add;
  } catch {
    // no config or not JSON: the built-in list alone
  }
  return [];
}

function main() {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    const say = (a) => process.stdout.write(`${JSON.stringify(a)}\n`);
    let e;
    try {
      e = JSON.parse(input);
    } catch {
      return say({ note: 'auto-approve-rules: stdin was not one JSON object, not approved' });
    }
    const root = e.projectRoot || process.cwd();
    const branch = e.task?.branch;
    let lines = null;
    if (branch && e.baseBranch) {
      try {
        const out = execFileSync('git', ['diff', '--numstat', '--no-color', `${e.baseBranch}...${branch}`], {
          cwd: root,
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
        });
        lines = linesOf(out);
      } catch {
        lines = null; // unknown size: never approved
      }
    }
    say(answerFor(e.task, { lines, protectedPaths: projectProtected(root) }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
