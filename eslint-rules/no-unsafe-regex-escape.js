// GUARDS-ROUND4-1 (G9): catch partial/broken escaping of dynamic values interpolated into `new RegExp(...)`
// (e.g. `name.replace(/\$/g, '\\$')` in lib/contextPack.js, which crashed with SyntaxError on SQL policy names
// containing parentheses or brackets like `CREATE POLICY "Users (admin)"`). Always use full regex metacharacter
// escaping (`escapeRe(name)` / `[.*+?^${}()|[\]\\]`).
'use strict';

function isPartialEscapeCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  if (
    node.callee.type !== 'MemberExpression' ||
    node.callee.computed ||
    node.callee.property.type !== 'Identifier' ||
    node.callee.property.name !== 'replace'
  ) {
    return false;
  }
  const pat = node.arguments[0];
  const rep = node.arguments[1];
  if (!pat || !rep) return false;
  // Only flag backslash-escaping replacements (e.g. '\\$' or '\\.'), not stripping replacements like .replace(/^\b|\b$/g, '').
  if (rep.type !== 'Literal' || typeof rep.value !== 'string' || !rep.value.includes('\\')) return false;
  // Literal regex like `/\$/g` or `/[.*+?]/g` missing full metacharacter class `.*+?^${}()|[\]\\`.
  if (pat.type === 'Literal' && pat.regex) {
    const src = pat.regex.pattern;
    // A full regex escape covers at least brackets, parens, plus, star, dot, and dollar.
    const hasFullClass = src.includes('(') && src.includes('[') && src.includes('*') && src.includes('+');
    if (!hasFullClass && (src.includes('$') || src.includes('.'))) return true;
  }
  return false;
}

function findPartialEscapes(expr, out) {
  if (!expr) return;
  if (isPartialEscapeCall(expr)) {
    out.push(expr);
    return;
  }
  if (expr.type === 'TemplateLiteral') {
    for (const e of expr.expressions) findPartialEscapes(e, out);
  } else if (expr.type === 'BinaryExpression' && expr.operator === '+') {
    findPartialEscapes(expr.left, out);
    findPartialEscapes(expr.right, out);
  }
}

module.exports = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      partialEscape:
        'Dynamic `new RegExp(...)` uses a partial .replace() escape (breaks on parens/brackets/metacharacters). Use escapeRe(...) or full /[.*+?^${}()|[\\]\\\\]/g escaping.',
    },
  },
  create(context) {
    return {
      NewExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'RegExp') return;
        const first = node.arguments[0];
        if (!first) return;
        const bad = [];
        findPartialEscapes(first, bad);
        for (const hit of bad) context.report({ node: hit, messageId: 'partialEscape' });
      },
    };
  },
};
