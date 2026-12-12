// GATE-LINT-1: a child process writing straight into the stdout of a command whose output is a contract (a hook's one
// JSON answer, the pulse's lines). The bug (audit 11.12, cli/pulseCheck.mjs before 50f85472): the CI recheck ran with
// `spawnSync(..., { stdio: 'inherit' })` after the away-loop end, whose contract is one line and nothing else, so its
// output landed in the pulse. Pipe the child and carry the line you need.
//
// Reported: `stdio: 'inherit'`, and `stdio: [x, 'inherit', ...]` (stdout inherited), in an options object. Wired only
// for the files with an output contract (eslint.config.js).
'use strict';

function inheritsStdout(value) {
  if (value?.type === 'Literal') return value.value === 'inherit';
  if (value?.type === 'ArrayExpression') {
    const out = value.elements[1];
    return out?.type === 'Literal' && out.value === 'inherit';
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'No inherited child stdout in a command whose stdout is a contract (hook JSON, pulse lines).' },
    schema: [],
    messages: {
      inherit:
        'A child with inherited stdout writes into this command\'s output contract (one JSON answer or one line). Pipe it and carry the line you need.',
    },
  },
  create(context) {
    return {
      Property(node) {
        if (node.computed) return;
        const key = node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? node.key.value : null;
        if (key === 'stdio' && inheritsStdout(node.value)) context.report({ node, messageId: 'inherit' });
      },
    };
  },
};
