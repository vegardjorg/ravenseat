// LINT-RULES-2 (HF-6, a6760c4f): a path list read from git with its quoting on. git quotes a path with a space or a
// non-ASCII letter ("pl\303\245n.md") unless core.quotepath is off, so a path from `git diff --name-only` no longer
// matched the owned file and the merge ownership check (lib/mergeGuard.js branchChangedOf) missed it. Read path lists
// with -z (NUL-separated, never quoted) or `-c core.quotepath=false`; the central helpers (cli/context.mjs gitRead,
// lib/queueGit.js) put QUOTE_OFF in front.
//
// Reported: a git call with a literal argument array that lists paths: `ls-files`; `diff`, `show`, `log`, `diff-tree`
// with `--name-only` / `--name-status`; when the array has neither -z / --null nor core.quotepath=false. A git call is
// spawnSync / execFileSync / spawn / execFile with 'git' as the command, or a helper named in `helpers` (none by
// default) with the array as its first argument.
// Not reported: an array with a spread (`...QUOTE_OFF`, the caller's flags) or a non-literal element before the
// subcommand, the files in `allow`, and the repo's own git helpers (git, gitRead, gitRun, ...): most put
// core.quotepath=off in front themselves (cli/context.mjs git), so their callers' arrays say nothing. `status
// --porcelain` is left out too: the code reads it for "is anything changed", where the quoting does not matter.
'use strict';

const path = require('node:path');

const DEFAULTS = {
  helpers: [],
  allow: [],
};
const SPAWNERS = new Set(['spawnSync', 'execFileSync', 'spawn', 'execFile']);
const NAME_LISTS = new Set(['diff', 'show', 'log', 'diff-tree']);

function calleeName(call) {
  const c = call.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

const str = (n) => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value : null);

/** Why an argument array prints quoted paths, or null when it does not (or cannot be told). */
function quotedList(arr) {
  if (arr?.type !== 'ArrayExpression') return null;
  if (arr.elements.some((e) => e?.type === 'SpreadElement')) return null;
  const lits = arr.elements.map(str);
  if (lits.some((s) => s === '-z' || s === '--null' || /^core\.quotepath=(false|off|no|0)$/i.test(s ?? ''))) return null;
  let sub = null;
  for (let i = 0; i < lits.length; i++) {
    const s = lits[i];
    if (s === '-C' || s === '-c') {
      i++;
      continue;
    }
    if (s == null) return null; // a variable before the subcommand: cannot tell
    if (s.startsWith('-')) continue;
    sub = s;
    break;
  }
  if (sub === 'ls-files') return 'ls-files';
  if (NAME_LISTS.has(sub)) {
    const flag = lits.find((s) => s === '--name-only' || s === '--name-status');
    if (flag) return `${sub} ${flag}`;
  }
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'A path list from git is read with -z or core.quotepath=false (a quoted path never matches).' },
    schema: [
      {
        type: 'object',
        properties: {
          helpers: { type: 'array', items: { type: 'string' } },
          allow: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      quoted:
        'git {{what}} quotes a path with a space or a non-ASCII letter, so it never matches a file name (HF-6): add -z (NUL-separated) or `-c core.quotepath=false`, or use the central helper (QUOTE_OFF).',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const helpers = new Set(opt.helpers);
    const rel = path.relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename()).split(path.sep).join('/');
    if (opt.allow.some((a) => rel === a || rel.endsWith(`/${a}`))) return {};
    return {
      CallExpression(node) {
        const callee = calleeName(node);
        let arr = null;
        if (SPAWNERS.has(callee) && str(node.arguments[0]) === 'git') arr = node.arguments[1];
        else if (helpers.has(callee)) arr = node.arguments[0];
        const what = quotedList(arr);
        if (what) context.report({ node: arr, messageId: 'quoted', data: { what } });
      },
    };
  },
};
