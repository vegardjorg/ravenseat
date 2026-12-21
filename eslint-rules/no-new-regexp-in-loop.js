// GUARDS-ROUND3-1 (G3): avoid compiling invariant `new RegExp(...)` objects inside loops or array callbacks
// (e.g. promptShape.js TEMP_READER rebuilt on every command check). Only flags patterns whose arguments are
// compile-time invariant (literals or ALL_CAPS module constants), so dynamic per-item regexes stay allowed.
'use strict';

const LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);
const ITER_METHODS = new Set(['map', 'filter', 'find', 'findIndex', 'some', 'every', 'forEach', 'reduce', 'flatMap']);

function isInvariantExpr(node) {
  if (!node) return true;
  if (node.type === 'Literal') return true;
  if (node.type === 'Identifier' && /^[A-Z][A-Z0-9_]{2,}$/.test(node.name)) return true;
  if (node.type === 'TemplateLiteral') return node.expressions.every(isInvariantExpr);
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return isInvariantExpr(node.left) && isInvariantExpr(node.right);
  }
  return false;
}

function insideLoop(node) {
  let cur = node.parent;
  while (cur) {
    if (LOOP_TYPES.has(cur.type)) return true;
    if (
      (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') &&
      cur.parent?.type === 'CallExpression' &&
      cur.parent.callee.type === 'MemberExpression' &&
      !cur.parent.callee.computed &&
      cur.parent.callee.property.type === 'Identifier' &&
      ITER_METHODS.has(cur.parent.callee.property.name)
    ) {
      return true;
    }
    // Stop at regular named function declarations (not array callbacks) so helper factories aren't blamed on outer loops.
    if (cur.type === 'FunctionDeclaration') return false;
    cur = cur.parent;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      hoist: 'Invariant `new RegExp(...)` inside a loop or array callback: hoist the compiled RegExp to module or outer scope.',
    },
  },
  create(context) {
    return {
      NewExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'RegExp') return;
        if (!node.arguments.length || !node.arguments.every(isInvariantExpr)) return;
        if (insideLoop(node)) context.report({ node, messageId: 'hoist' });
      },
    };
  },
};
