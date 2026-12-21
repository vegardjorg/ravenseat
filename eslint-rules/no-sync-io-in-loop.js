// GUARDS-ROUND3-1 (G1): catch hot-path config/host lookups (`CL.currentHost()`, `cfg()`, `config()`) inside loops
// or array iteration callbacks (caused 650k+ orchestrator.json reads in Timeline selectNext & queueSchedule), as well
// as `git worktree list` / synchronous fs probes inside nested loops unless explicitly annotated `// sync-io-ok:`.
'use strict';

const LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);
const ITER_METHODS = new Set(['map', 'filter', 'find', 'findIndex', 'some', 'every', 'forEach', 'reduce', 'flatMap']);

function loopDepth(node) {
  let depth = 0;
  let cur = node.parent;
  while (cur) {
    if (LOOP_TYPES.has(cur.type)) depth++;
    else if (
      (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') &&
      cur.parent?.type === 'CallExpression' &&
      cur.parent.callee.type === 'MemberExpression' &&
      !cur.parent.callee.computed &&
      cur.parent.callee.property.type === 'Identifier' &&
      ITER_METHODS.has(cur.parent.callee.property.name)
    ) {
      depth++;
    } else if (cur.type === 'FunctionDeclaration') {
      break;
    }
    cur = cur.parent;
  }
  return depth;
}

function hasOkComment(sourceCode, node) {
  const line = node.loc?.start?.line;
  if (!line) return false;
  for (const c of sourceCode.getAllComments()) {
    if ((c.loc.end.line === line || c.loc.end.line === line - 1) && /sync-io-ok\b/i.test(c.value)) return true;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      hoistLookup: '{{what}} called inside a loop or array callback: hoist it once before the loop to avoid repeated disk reads.',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      CallExpression(node) {
        const c = node.callee;
        let what = null;
        if (
          c.type === 'MemberExpression' &&
          !c.computed &&
          c.property.type === 'Identifier' &&
          c.property.name === 'currentHost'
        ) {
          what = 'currentHost()';
        } else if (c.type === 'Identifier' && c.name === 'cfg' && node.arguments.length === 0) {
          what = 'cfg()';
        } else if (
          c.type === 'MemberExpression' &&
          !c.computed &&
          c.object.type === 'Identifier' &&
          (c.object.name === 'QC' || c.object.name === 'KK') &&
          c.property.type === 'Identifier' &&
          c.property.name === 'config' &&
          node.arguments.length === 0
        ) {
          what = `${c.object.name}.config()`;
        }
        if (!what) return;
        if (loopDepth(node) > 0 && !hasOkComment(sourceCode, node)) {
          context.report({ node, messageId: 'hoistLookup', data: { what } });
        }
      },
    };
  },
};
