// GATE-LINT-1: Date.parse compared without a NaN guard. Date.parse gives NaN for a missing or broken time, and every
// comparison with NaN is false, so the branch silently goes one way. The bug (audit 11.12, owner-first queue,
// lib/clients/claude/ownerPending.js before 50f85472): `queued.filter((q) => !(now - Date.parse(q.at) > MAX))` kept a
// message with a broken time for ever. Keep the time in a name and test Number.isFinite (or isNaN) before comparing.
//
// Reported: Date.parse(...) as an operand of < > <= >=, also through one `-` or `+` (now - Date.parse(x) > max).
// Not reported: the result kept in a name, or Number.isFinite(Date.parse(x)) itself.
//
// LINT-GUARD-2, the ratchet: with the option `baseline` ({ '<repo/relative/file>': count }) a file may keep up to its
// count of reported sites (the existing ones), and one above it gets every site reported; a file not listed has 0.
// Without the option every site is reported.
'use strict';

const path = require('node:path');

/** The linted file as a repo-relative path with forward slashes (relative to ESLint's cwd). */
function repoPath(context) {
  const file = context.filename;
  const rel = path.isAbsolute(file) ? path.relative(context.cwd, file) : file;
  return rel.split(path.sep).join('/').replace(/^\.\//, '');
}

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
    schema: [
      {
        type: 'object',
        properties: { baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 } } },
        additionalProperties: false,
      },
    ],
    messages: {
      compare:
        'Date.parse(...) compared without a NaN guard: a missing or broken time makes the comparison false. Keep it in a name and check Number.isFinite first.',
      overBaseline:
        'Date.parse(...) compared without a NaN guard ({{count}} in this file, baseline {{allowed}}): a missing or broken time makes the comparison false. Keep it in a name and check Number.isFinite first, and do not raise the baseline.',
    },
  },
  create(context) {
    const counts = context.options[0]?.baseline;
    const hits = [];
    return {
      CallExpression(node) {
        if (!isDateParse(node)) return;
        let p = node.parent;
        if (p?.type === 'BinaryExpression' && ARITH.has(p.operator)) p = p.parent;
        if (p?.type !== 'BinaryExpression' || !RELATIONAL.has(p.operator)) return;
        if (counts) hits.push(node);
        else context.report({ node, messageId: 'compare' });
      },
      'Program:exit'() {
        if (!counts || hits.length === 0) return;
        const allowed = counts[repoPath(context)] ?? 0;
        if (hits.length <= allowed) return;
        for (const node of hits) context.report({ node, messageId: 'overBaseline', data: { count: hits.length, allowed } });
      },
    };
  },
};
