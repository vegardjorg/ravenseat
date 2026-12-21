// GUARDS-ROUND3-1 (G2): template-literal attribute selectors like `[data-scroll="${n}"]` in querySelector /
// querySelectorAll must escape dynamic values with CSS.escape(...) so colons, quotes or brackets never break or
// inject into the selector (fixed in queue-board/plans/plans.js:619).
'use strict';

function isEscaped(expr) {
  if (!expr) return false;
  if (expr.type === 'CallExpression') {
    if (
      expr.callee.type === 'MemberExpression' &&
      !expr.callee.computed &&
      expr.callee.object.type === 'Identifier' &&
      expr.callee.object.name === 'CSS' &&
      expr.callee.property.type === 'Identifier' &&
      expr.callee.property.name === 'escape'
    ) {
      return true;
    }
    if (expr.callee.type === 'Identifier' && /^escape/i.test(expr.callee.name)) return true;
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unescaped: 'Attribute selector interpolation inside {{method}}(...) must wrap dynamic values with CSS.escape(...).',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== 'MemberExpression' || callee.computed || callee.property.type !== 'Identifier') return;
        const method = callee.property.name;
        if (method !== 'querySelector' && method !== 'querySelectorAll') return;
        const arg = node.arguments[0];
        if (!arg || arg.type !== 'TemplateLiteral' || !arg.expressions.length) return;
        for (let i = 0; i < arg.expressions.length; i++) {
          const before = arg.quasis[i]?.value?.raw ?? '';
          const after = arg.quasis[i + 1]?.value?.raw ?? '';
          // Matches [attr="...${expr}..." or [attr='...${expr}...'
          if (/\[[^\]]*=\s*["'][^"']*$/.test(before) && /^[^"']*["']/.test(after) && !isEscaped(arg.expressions[i])) {
            context.report({ node: arg.expressions[i], messageId: 'unescaped', data: { method } });
          }
        }
      },
    };
  },
};
