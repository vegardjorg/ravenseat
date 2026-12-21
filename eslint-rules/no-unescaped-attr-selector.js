// GUARDS-ROUND3-1 + ROUND4 (G2): template-literal attribute selectors like `[data-scroll="${n}"]` or
// `[data-key="${a}-${b}"]` or `[data-scroll=${n}]` in querySelector/querySelectorAll must escape dynamic values
// with CSS.escape(...) or a dedicated CSS-attribute escape helper (escapeAttr/escapeCss/cssEscape) — never
// escapeHtml or unescaped interpolation.
'use strict';

const SAFE_CSS_ESCAPE_HELPER = /^(?:cssEscape|escapeCss|escapeAttr|attrEscape)$/i;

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
    if (expr.callee.type === 'Identifier' && SAFE_CSS_ESCAPE_HELPER.test(expr.callee.name)) return true;
  }
  return false;
}

/**
 * Walks cumulative raw quasi text to determine whether each template expression sits inside an attribute selector
 * value (`[attr=...]` — quoted or unquoted, single or multi-interpolation).
 */
function findAttrValueExpressions(tpl) {
  const flagged = [];
  let inBracket = false;
  let afterEq = false;
  let quote = null;
  for (let i = 0; i < tpl.quasis.length; i++) {
    const raw = tpl.quasis[i]?.value?.raw ?? '';
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j];
      if (quote) {
        if (ch === '\\' && j + 1 < raw.length) {
          j++;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '[') {
        inBracket = true;
        afterEq = false;
      } else if (ch === ']') {
        inBracket = false;
        afterEq = false;
      } else if (inBracket && ch === '=' && !afterEq) {
        afterEq = true;
      } else if (inBracket && afterEq && (ch === '"' || ch === "'")) {
        quote = ch;
      }
    }
    if (i < tpl.expressions.length && inBracket && afterEq) {
      flagged.push(tpl.expressions[i]);
    }
  }
  return flagged;
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unescaped:
        'Attribute selector interpolation inside {{method}}(...) must wrap dynamic values with CSS.escape(...) or escapeAttr(...).',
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
        for (const expr of findAttrValueExpressions(arg)) {
          if (!isEscaped(expr)) {
            context.report({ node: expr, messageId: 'unescaped', data: { method } });
          }
        }
      },
    };
  },
};
