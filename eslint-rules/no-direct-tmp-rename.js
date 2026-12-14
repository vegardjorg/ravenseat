// LINT-RULES-2 (GL-3 and the renameGuard scan): an atomic write that renames its own tmp file. The bug (GL-3, 5f512dd3):
// `fs.writeFileSync(tmp, text); renameWithRetry(tmp, file);` left `<file>.<pid>.tmp` behind when the rename failed
// (several status lines at once leaked session-cost.json.*.tmp). lib/store/fileBackend.js writeText/writeJson take a
// unique tmp name, rename it through renameWithRetry and remove it on a failure. A raw fs.renameSync is also refused on
// Windows while a reader holds the target (EPERM), which lib/stateFile.js renameWithRetry retries (renameGuard).
//
// Reported:
//   'tmp': renameSync or renameWithRetry whose source looks like a tmp file (a name with tmp/temp, `${f}.tmp`), outside
//          the files in `allow`, unless the call sits in a try whose catch or finally removes that same tmp
//          (rmSync/unlinkSync on it). Use fileBackend.writeText / writeJson.
//   'raw': a raw renameSync call (not renameWithRetry) beyond the per-file count in `rawAllowed` (repo-relative path ->
//          { count }), the allow list in tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json.
'use strict';

const path = require('node:path');

const DEFAULTS = {
  allow: ['plugin/scripts/orchestrator/lib/store/fileBackend.js', 'plugin/scripts/orchestrator/lib/stateFile.js'],
  rawAllowed: {},
};
const TMP_NAME = /tmp|temp/i;
const REMOVE = new Set(['rmSync', 'unlinkSync', 'rm', 'unlink']);

function calleeName(call) {
  const c = call.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

/** True when an expression names a tmp file: tmp, t.tmp, tempOf(f), `${file}.tmp`, file + '.tmp'. */
function looksTmp(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return TMP_NAME.test(node.name);
  if (node.type === 'MemberExpression') return !node.computed && node.property.type === 'Identifier' && TMP_NAME.test(node.property.name);
  if (node.type === 'CallExpression') return TMP_NAME.test(calleeName(node) ?? '');
  if (node.type === 'Literal') return typeof node.value === 'string' && /\.tmp$/.test(node.value);
  if (node.type === 'TemplateLiteral') return node.quasis.some((q) => /\.tmp\b/.test(q.value.raw));
  if (node.type === 'BinaryExpression' && node.operator === '+') return looksTmp(node.left) || looksTmp(node.right);
  return false;
}

/** The repo-relative path of the linted file, with forward slashes. */
function relPath(context) {
  const cwd = context.cwd ?? process.cwd();
  return path.relative(cwd, context.filename ?? context.getFilename()).split(path.sep).join('/');
}

/** True when `root` holds a remove call (rmSync/unlinkSync/...) of the expression with this source text. */
function removes(root, text, sourceCode) {
  let found = false;
  const keys = sourceCode.visitorKeys;
  (function walk(n) {
    if (found || !n || typeof n.type !== 'string') return;
    if (n.type === 'CallExpression' && REMOVE.has(calleeName(n)) && n.arguments[0] && sourceCode.getText(n.arguments[0]) === text) {
      found = true;
      return;
    }
    for (const k of keys[n.type] ?? []) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk);
      else walk(v);
    }
  })(root);
  return found;
}

/** True when the call sits in a try block whose catch or finally removes the tmp it renames. */
function cleanedUp(call, text, sourceCode) {
  let child = call;
  for (let n = call.parent; n; child = n, n = n.parent) {
    if (n.type === 'TryStatement' && child === n.block) {
      if (removes(n.handler?.body, text, sourceCode) || removes(n.finalizer, text, sourceCode)) return true;
    }
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      if (n.parent?.type !== 'CallExpression') return false; // a callback passed on (busyRetry(() => ...)) keeps looking
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Atomic writes go through lib/store/fileBackend.js (tmp removed on a failure); raw renames through renameWithRetry.' },
    schema: [
      {
        type: 'object',
        properties: {
          allow: { type: 'array', items: { type: 'string' } },
          rawAllowed: { type: 'object', additionalProperties: { type: 'object', properties: { count: { type: 'integer' } } } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      tmp: '{{callee}}() renames a tmp file by hand: a failed rename leaves the tmp behind (GL-3). Write with lib/store/fileBackend.js writeText/writeJson, or remove the tmp in a catch/finally.',
      raw: 'A raw renameSync fails on Windows while a reader holds the target (EPERM): use lib/stateFile.js renameWithRetry, or add the file with a reason to tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json.',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const rel = relPath(context);
    const exempt = opt.allow.some((a) => rel === a || rel.endsWith(`/${a}`));
    const rawCount = opt.rawAllowed[rel]?.count ?? 0;
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const raw = [];
    return {
      CallExpression(node) {
        const callee = calleeName(node);
        if (callee !== 'renameSync' && callee !== 'renameWithRetry') return;
        if (exempt) return;
        const from = node.arguments[0];
        let reported = false;
        if (looksTmp(from) && !cleanedUp(node, sourceCode.getText(from), sourceCode)) {
          context.report({ node, messageId: 'tmp', data: { callee } });
          reported = true;
        }
        if (callee === 'renameSync') raw.push({ node, reported });
      },
      'Program:exit'() {
        for (const r of raw.slice(rawCount)) if (!r.reported) context.report({ node: r.node, messageId: 'raw' });
      },
    };
  },
};
