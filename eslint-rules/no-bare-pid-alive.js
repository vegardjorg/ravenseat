// LINT-RULES-2 (GL-2, 1bea0c61): a stored pid judged alive with `process.kill(pid, 0)` alone. Windows and Linux reuse
// pids, so a lock or run row of a process that died long ago looks alive for ever when another process got its pid,
// and nothing takes the lock over. lib/pidIdentity.js judges a stored pid with its start time (holderAlive) and owns
// the one bare check (pidAlive); lib/mergeLock.js is the other place allowed to call it.
//
// Reported: process.kill(x, 0) outside the files in `allow`. Use require('./pidIdentity.js').pidAlive (or holderAlive
// for a stored holder with its start time).
'use strict';

const path = require('node:path');

const DEFAULTS = {
  allow: ['plugin/scripts/orchestrator/lib/pidIdentity.js', 'plugin/scripts/orchestrator/lib/mergeLock.js'],
};

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Liveness of a pid is judged in lib/pidIdentity.js (pid reuse), not with a bare process.kill(pid, 0).' },
    schema: [{ type: 'object', properties: { allow: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      bare: 'process.kill(pid, 0) says "alive" for a reused pid (GL-2): use lib/pidIdentity.js pidAlive, or holderAlive for a stored holder with its start time.',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const rel = path.relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename()).split(path.sep).join('/');
    if (opt.allow.some((a) => rel === a || rel.endsWith(`/${a}`))) return {};
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type !== 'MemberExpression' || c.computed || c.property.name !== 'kill') return;
        if (c.object.type !== 'Identifier' || c.object.name !== 'process') return;
        const sig = node.arguments[1];
        if (sig?.type === 'Literal' && sig.value === 0) context.report({ node, messageId: 'bare' });
      },
    };
  },
};
