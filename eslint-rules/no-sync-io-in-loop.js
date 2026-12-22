// GUARDS-ROUND3-1 + ROUND4 (G1): catch hot-path config/host lookups (`CL.currentHost()`, `cfg()`, `config()`)
// inside loop bodies or array iteration callbacks (caused 650k+ orchestrator.json reads in Timeline selectNext &
// queueSchedule). Skips one-shot loop headers (`for (const x of cfg().items)`), deferred non-iterator closures
// (`const fn = () => cfg()`), and lines annotated `// sync-io-ok:`.
'use strict';

const LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);
const ITER_METHODS = new Set([
  'map',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'some',
  'every',
  'forEach',
  'reduce',
  'reduceRight',
  'flatMap',
  'sort',
]);

function isIterCallback(fnNode) {
  return (
    fnNode.parent?.type === 'CallExpression' &&
    fnNode.parent.callee.type === 'MemberExpression' &&
    !fnNode.parent.callee.computed &&
    fnNode.parent.callee.property.type === 'Identifier' &&
    ITER_METHODS.has(fnNode.parent.callee.property.name)
  );
}

function loopDepth(node) {
  let depth = 0;
  let prev = node;
  let cur = node.parent;
  while (cur) {
    if (cur.type === 'ForOfStatement' || cur.type === 'ForInStatement') {
      if (prev === cur.body) depth++;
    } else if (cur.type === 'ForStatement') {
      if (prev !== cur.init) depth++;
    } else if (LOOP_TYPES.has(cur.type)) {
      depth++;
    } else if (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') {
      if (isIterCallback(cur)) depth++;
      else break; // deferred closure (not an array-iteration callback): not executed per loop iteration
    } else if (cur.type === 'FunctionDeclaration') {
      break;
    }
    prev = cur;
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
        } else if (c.type === 'Identifier' && (c.name === 'cfg' || c.name === 'config') && node.arguments.length === 0) {
          what = `${c.name}()`;
        } else if (
          c.type === 'MemberExpression' &&
          !c.computed &&
          c.property.type === 'Identifier' &&
          c.property.name === 'config' &&
          ((c.object.type === 'Identifier' && (c.object.name === 'QC' || c.object.name === 'KK')) ||
            (c.object.type === 'CallExpression' &&
              c.object.callee.type === 'Identifier' &&
              c.object.callee.name === 'require' &&
              typeof c.object.arguments[0]?.value === 'string' &&
              /queueConfig\.js$/.test(c.object.arguments[0].value)))
        ) {
          what = 'queueConfig.config()';
        }
        if (!what) return;
        if (loopDepth(node) > 0 && !hasOkComment(sourceCode, node)) {
          context.report({ node, messageId: 'hoistLookup', data: { what } });
        }
      },
    };
  },
};
