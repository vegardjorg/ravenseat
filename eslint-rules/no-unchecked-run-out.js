// GATE-LINT-1: a git/spawn run's output read without its exit code (fail open). The bug (audit 11.12, cli/merge.mjs
// before 50f85472): `const diff = gitRun(['diff', ...]).out;` read an unreadable diff as empty, so focus was 0 and the
// catalog stop never came. The run result carries the exit code next to the output; read it before the output.
//
// Reported:
//   gitRun(args).out                       (output straight off the call)
//   const { out } = gitRun(args)           (output destructured, no code/status beside it)
//   const r = gitRun(args); use(r.out)     (r.out read, and r.code / r.status / r.ok / r.error never read)
// Not reported: a result that is passed on whole (returned, an argument, spread, stored): the reader checks it.
'use strict';

const DEFAULTS = {
  callees: ['gitRun', 'runGit', 'spawnSync'],
  fields: ['out', 'stdout'],
  checks: ['code', 'status', 'ok', 'error', 'signal', 'failed', 'exitCode'],
};

/** The called name: `f(...)` gives f, `a.b.f(...)` gives f; an awaited call is unwrapped. */
function calleeName(node) {
  let n = node;
  if (n?.type === 'AwaitExpression') n = n.argument;
  if (n?.type !== 'CallExpression') return null;
  const c = n.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

function propName(member) {
  if (member.computed) return member.property.type === 'Literal' ? String(member.property.value) : null;
  return member.property.type === 'Identifier' ? member.property.name : null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Read a run result\'s exit code before its output (a failed git/spawn call must not read as empty output).' },
    schema: [
      {
        type: 'object',
        properties: {
          callees: { type: 'array', items: { type: 'string' } },
          fields: { type: 'array', items: { type: 'string' } },
          checks: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      direct: '{{callee}}(...).{{field}} reads the output without the exit code: keep the result and check its code/status first (fail closed).',
      unchecked: '{{name}}.{{field}} is read but its exit code ({{checks}}) never is: a failed {{callee}} call reads as empty output (fail open).',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const callees = new Set(opt.callees);
    const fields = new Set(opt.fields);
    const checks = new Set(opt.checks);
    const checkText = opt.checks.slice(0, 2).map((c) => `.${c}`).join(' or ');
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    return {
      MemberExpression(node) {
        const field = propName(node);
        if (!fields.has(field)) return;
        const callee = calleeName(node.object);
        if (!callees.has(callee)) return;
        context.report({ node, messageId: 'direct', data: { callee, field } });
      },
      VariableDeclarator(node) {
        const callee = calleeName(node.init);
        if (!callees.has(callee)) return;
        if (node.id.type === 'ObjectPattern') {
          const keys = node.id.properties.map((p) => (p.type === 'Property' && !p.computed && p.key.type === 'Identifier' ? p.key.name : null));
          if (node.id.properties.some((p) => p.type === 'RestElement')) return;
          const field = keys.find((k) => fields.has(k));
          if (field && !keys.some((k) => checks.has(k)))
            context.report({ node: node.id, messageId: 'unchecked', data: { name: '{ ... }', field, callee, checks: checkText } });
          return;
        }
        if (node.id.type !== 'Identifier') return;
        const [variable] = sourceCode.getDeclaredVariables(node);
        if (!variable) return;
        let outRead = null;
        let checked = false;
        for (const ref of variable.references) {
          if (ref.init || ref.identifier === node.id) continue;
          const parent = ref.identifier.parent;
          if (parent?.type === 'MemberExpression' && parent.object === ref.identifier) {
            const name = propName(parent);
            if (fields.has(name)) outRead ??= { node: parent, field: name };
            else if (checks.has(name)) checked = true;
            else if (name == null) checked = true; // a computed read: cannot tell, trust it
            continue;
          }
          // Anything else (returned, passed on, spread, compared, reassigned) hands the whole result on.
          checked = true;
        }
        if (outRead && !checked)
          context.report({
            node: outRead.node,
            messageId: 'unchecked',
            data: { name: node.id.name, field: outRead.field, callee, checks: checkText },
          });
      },
    };
  },
};
