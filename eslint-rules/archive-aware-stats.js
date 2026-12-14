// GATE-LINT-1: a stats or cost reader fed queue.json alone. Done tasks move to queue-archive.json
// (history.archiveDoneAfterDays, 1 day locally since 11.12), so a model built from queue.json alone has almost no done
// work. The bug (audit 11.12, 50f85472): `CE.costModel(queue)` in cli/run.mjs, cli/tracks.mjs, cli/view.mjs and
// hook-context.mjs, and `S.ageBounds(queue)` in cli/decide.mjs and the board's state; the fix wraps the queue in
// queueArchive.withArchive(queue, folder).
//
// Reported: a call through a module object (`CE.costModel(x)`, `S.ageBounds(x)`) whose first argument is not a
// withArchive(...) call or a name set from one; for `forecast` the `queue:` property of its options object.
// Not reported: a plain `costModel(queue)` inside its own module (the caller decided), and a function parameter
// passed on (the caller decides: a lib helper that takes the queue it is given).
'use strict';

const DEFAULTS = {
  functions: ['costModel', 'ageBounds'],
  optionFunctions: ['forecast'],
  wrappers: ['withArchive'],
};

function callName(node) {
  if (node?.type !== 'CallExpression') return null;
  const c = node.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Feed stats and cost readers the queue with its archive (queueArchive.withArchive).' },
    schema: [
      {
        type: 'object',
        properties: {
          functions: { type: 'array', items: { type: 'string' } },
          optionFunctions: { type: 'array', items: { type: 'string' } },
          wrappers: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      bare: '{{fn}}() reads done work, but gets the queue without its archive: wrap it in withArchive(queue, folder) (done tasks move to queue-archive.json).',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const fns = new Set(opt.functions);
    const optFns = new Set(opt.optionFunctions);
    const wrappers = new Set(opt.wrappers);
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    /** True when a value is made from a wrapper call: withArchive(q), f(withArchive(q)).queue, ... (first arguments). */
    function derived(value) {
      if (value?.type === 'MemberExpression') return derived(value.object);
      if (value?.type !== 'CallExpression') return false;
      return wrappers.has(callName(value)) || derived(value.arguments[0]);
    }

    /** True when the value is the queue with its archive, or a parameter the caller fills (not this file's choice). */
    function archived(value, scopeNode) {
      if (!value) return true; // no argument: the module's own default
      if (derived(value)) return true;
      if (value.type === 'ConditionalExpression') return archived(value.consequent, scopeNode) && archived(value.alternate, scopeNode);
      if (value.type !== 'Identifier') return false;
      let scope = sourceCode.getScope(scopeNode);
      while (scope) {
        const v = scope.set.get(value.name);
        if (v) {
          const def = v.defs[0];
          if (!def) return true; // a global: cannot tell
          if (def.type === 'Parameter') return true;
          if (def.type === 'Variable' && def.node.type === 'VariableDeclarator') {
            const init = def.node.init;
            // A name set from a wrapper, or reassigned later (let): trust the wrapper when any write is one.
            if (derived(init)) return true;
            return v.references.some((r) => r.isWrite() && r.writeExpr && derived(r.writeExpr));
          }
          return true;
        }
        scope = scope.upper;
      }
      return true;
    }

    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type !== 'MemberExpression' || c.computed || c.property.type !== 'Identifier') return;
        const fn = c.property.name;
        if (fns.has(fn)) {
          if (!archived(node.arguments[0], node)) context.report({ node, messageId: 'bare', data: { fn } });
          return;
        }
        if (optFns.has(fn)) {
          const o = node.arguments[0];
          if (o?.type !== 'ObjectExpression') return;
          const q = o.properties.find((p) => p.type === 'Property' && !p.computed && p.key.type === 'Identifier' && p.key.name === 'queue');
          if (q && !archived(q.value, node)) context.report({ node, messageId: 'bare', data: { fn } });
        }
      },
    };
  },
};
