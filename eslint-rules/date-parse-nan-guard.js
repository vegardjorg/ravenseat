// GATE-LINT-1: Date.parse compared without a NaN guard. Date.parse gives NaN for a missing or broken time, and every
// comparison with NaN is false, so the branch silently goes one way. The bug (audit 11.12, owner-first queue,
// lib/clients/claude/ownerPending.js before 50f85472): `queued.filter((q) => !(now - Date.parse(q.at) > MAX))` kept a
// message with a broken time for ever. Keep the time in a name and test Number.isFinite (or isNaN) before comparing.
//
// Reported: Date.parse(...) as an operand of < > <= >=, also through one `-` or `+` (now - Date.parse(x) > max).
// Not reported: the result kept in a name, or Number.isFinite(Date.parse(x)) itself.
'use strict';

const RELATIONAL = new Set(['<', '>', '<=', '>=']);
const ARITH = new Set(['-', '+']);

function isDateParse(node) {
  const c = node?.type === 'CallExpression' ? node.callee : null;
  return (
    c?.type === 'MemberExpression' &&
    !c.computed &&
    c.object.type === 'Identifier' &&
    c.object.name === 'Date' &&
    c.property.type === 'Identifier' &&
    c.property.name === 'parse'
  );
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Guard Date.parse against NaN before a comparison (NaN compares false both ways).' },
    schema: [],
    messages: {
      compare:
        'Date.parse(...) compared without a NaN guard: a missing or broken time makes the comparison false. Keep it in a name and check Number.isFinite first.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isDateParse(node)) return;
        let p = node.parent;
        if (p?.type === 'BinaryExpression' && ARITH.has(p.operator)) p = p.parent;
        if (p?.type === 'BinaryExpression' && RELATIONAL.has(p.operator)) context.report({ node, messageId: 'compare' });
      },
    };
  },
};
