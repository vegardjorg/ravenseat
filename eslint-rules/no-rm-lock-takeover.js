// GATE-LINT-1: a dead holder's lock taken over by remove + exclusive create. Two waiters can both see the holder dead;
// the second one's remove then deletes the lock the first has just created, and both run. The bug (audit 11.12,
// hook-dialog-alert.mjs before 50f85472): `fs.rmSync(lock, { force: true }); fs.writeFileSync(lock, pid, { flag: 'wx' })`.
// The fix renames the lock aside first (only one rename wins), as lib/renameGuard.js and the merge lock do.
//
// Reported: in one block, rmSync/unlinkSync(X) followed by writeFileSync(X, ..., { flag: 'wx' }) or openSync(X, 'wx')
// on the same path expression X. Not reported: a remove of another path (the renamed-aside copy) before the create.
'use strict';

const REMOVE = new Set(['rmSync', 'unlinkSync']);

function method(call) {
  const c = call.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

function isExclusive(flag) {
  return flag?.type === 'Literal' && typeof flag.value === 'string' && flag.value.includes('x');
}

/** The path of an exclusive create: writeFileSync(p, data, { flag: 'wx' }) or openSync(p, 'wx'). */
function exclusiveCreatePath(call) {
  const m = method(call);
  if (m === 'openSync' && isExclusive(call.arguments[1])) return call.arguments[0];
  if (m === 'writeFileSync') {
    const o = call.arguments[2];
    const flag = o?.type === 'ObjectExpression' && o.properties.find((p) => p.type === 'Property' && !p.computed && p.key.name === 'flag');
    if (flag && isExclusive(flag.value)) return call.arguments[0];
  }
  return null;
}

/** Every call in a statement, not into nested functions. */
function callsIn(node, out = []) {
  if (!node || typeof node.type !== 'string') return out;
  if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression' || node.type === 'FunctionDeclaration') return out;
  if (node.type === 'CallExpression') out.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const v = node[key];
    if (Array.isArray(v)) for (const x of v) callsIn(x, out);
    else if (v && typeof v.type === 'string') callsIn(v, out);
  }
  return out;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Take over a dead lock by renaming it aside, never by remove + exclusive create.' },
    schema: [],
    messages: {
      takeover:
        '{{rm}}({{path}}) then an exclusive create of the same path: a second waiter can delete the lock the first just took. Rename the lock aside first (only one rename wins).',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const reported = new Set(); // an inner block is walked from its outer block too
    function check(body) {
      const removes = [];
      for (const stmt of body) {
        for (const call of callsIn(stmt)) {
          const m = method(call);
          if (REMOVE.has(m) && call.arguments[0]) removes.push({ call, m, text: sourceCode.getText(call.arguments[0]) });
          const p = exclusiveCreatePath(call);
          if (!p) continue;
          const text = sourceCode.getText(p);
          const hit = removes.find((r) => r.text === text);
          if (!hit || reported.has(hit.call)) continue;
          reported.add(hit.call);
          context.report({ node: hit.call, messageId: 'takeover', data: { rm: hit.m, path: text } });
        }
      }
    }
    return {
      BlockStatement(node) {
        check(node.body);
      },
      Program(node) {
        check(node.body);
      },
    };
  },
};
