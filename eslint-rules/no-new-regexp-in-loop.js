// GUARDS-ROUND3-1 + ROUND4 (G3): avoid compiling invariant `new RegExp(...)` objects inside loop bodies or array
// callbacks. Skips one-shot loop headers (`for (const m of text.matchAll(new RegExp(...)))`), deferred closures,
// loop-bound ALL_CAPS identifiers, and stateful `g`/`y` regexes unless passed directly to `.matchAll(...)`.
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

function collectBindingNames(pat, out) {
  if (!pat) return;
  if (pat.type === 'Identifier') out.add(pat.name);
  else if (pat.type === 'VariableDeclaration') {
    for (const d of pat.declarations) collectBindingNames(d.id, out);
  } else if (pat.type === 'ArrayPattern') {
    for (const e of pat.elements) collectBindingNames(e, out);
  } else if (pat.type === 'ObjectPattern') {
    for (const p of pat.properties) collectBindingNames(p.value ?? p.argument, out);
  } else if (pat.type === 'AssignmentPattern') collectBindingNames(pat.left, out);
  else if (pat.type === 'RestElement') collectBindingNames(pat.argument, out);
}

function isIterCallback(fnNode) {
  return (
    fnNode.parent?.type === 'CallExpression' &&
    fnNode.parent.callee.type === 'MemberExpression' &&
    !fnNode.parent.callee.computed &&
    fnNode.parent.callee.property.type === 'Identifier' &&
    ITER_METHODS.has(fnNode.parent.callee.property.name)
  );
}

/** Returns `{ inLoop, loopBindings }`: true only when inside a loop body / iterator callback (not headers or deferred closures). */
function loopInfo(node) {
  const loopBindings = new Set();
  let inLoop = false;
  let prev = node;
  let cur = node.parent;
  while (cur) {
    if (cur.type === 'ForOfStatement' || cur.type === 'ForInStatement') {
      if (prev === cur.body) {
        inLoop = true;
        collectBindingNames(cur.left, loopBindings);
      }
    } else if (cur.type === 'ForStatement') {
      if (prev !== cur.init) {
        inLoop = true;
        collectBindingNames(cur.init, loopBindings);
      }
    } else if (LOOP_TYPES.has(cur.type)) {
      inLoop = true;
    } else if (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression') {
      if (isIterCallback(cur)) {
        inLoop = true;
        for (const p of cur.params ?? []) collectBindingNames(p, loopBindings);
      } else {
        break;
      }
    } else if (cur.type === 'FunctionDeclaration') {
      break;
    }
    prev = cur;
    cur = cur.parent;
  }
  return { inLoop, loopBindings };
}

function isInvariantExpr(node, loopBindings) {
  if (!node) return true;
  if (node.type === 'Literal') return true;
  if (node.type === 'Identifier' && /^[A-Z][A-Z0-9_]{2,}$/.test(node.name)) return !loopBindings.has(node.name);
  if (node.type === 'TemplateLiteral') return node.expressions.every((e) => isInvariantExpr(e, loopBindings));
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return isInvariantExpr(node.left, loopBindings) && isInvariantExpr(node.right, loopBindings);
  }
  return false;
}

function hasStatefulFlags(node) {
  const flagsArg = node.arguments[1];
  if (!flagsArg || flagsArg.type !== 'Literal' || typeof flagsArg.value !== 'string') return false;
  return /[gy]/.test(flagsArg.value);
}

function isDirectMatchAllArg(node) {
  return (
    node.parent?.type === 'CallExpression' &&
    node.parent.callee.type === 'MemberExpression' &&
    !node.parent.callee.computed &&
    node.parent.callee.property.type === 'Identifier' &&
    node.parent.callee.property.name === 'matchAll'
  );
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
        if (!node.arguments.length) return;
        const { inLoop, loopBindings } = loopInfo(node);
        if (!inLoop) return;
        if (!node.arguments.every((a) => isInvariantExpr(a, loopBindings))) return;
        // Stateful /g or /y RegExp hoisted out of a loop shares lastIndex across iterations unless used only in matchAll().
        if (hasStatefulFlags(node) && !isDirectMatchAllArg(node)) return;
        context.report({ node, messageId: 'hoist' });
      },
    };
  },
};
