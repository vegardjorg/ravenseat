// LINT-RULES-2 (SHARD-BAL, PHASE-RECURSE-1 73e8e41f): a script that is both a command and a module. A test or another
// script imports it for one export, and the import runs the command's top-level work too: scripts/test-phases.mjs ran
// nested vitest runs in the phase child until its entry block ran once per process. A script with exports keeps its
// run behind an entry guard: `if (startedAs(import.meta.url)) main();` (startedAs: orchestrator/lib/projectRoot.js). Not a
// text comparison with process.argv[1]: started through a folder link, that is false and the script exits 0 without
// running.
//
// Reported, in a module with an export: a top-level statement (not inside an `if` whose test reads import.meta) that
// calls a child-process function (spawn, spawnSync, exec, execSync, execFile, execFileSync, fork) or a run function
// (`runners`: main, run), awaited or not, as a statement or a declaration's value.
// Not reported: a module without exports (a plain command script), calls inside functions, and guarded blocks.
'use strict';

const DEFAULTS = {
  runners: ['main', 'run'],
};
const SPAWN = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);

function calleeName(call) {
  const c = call.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

/** The call a top-level expression starts: unwraps await, void, `x.then(...).catch(...)` and `a ?? b` chains. */
function baseCall(node) {
  let n = node;
  for (;;) {
    if (!n) return null;
    if (n.type === 'AwaitExpression' || (n.type === 'UnaryExpression' && n.operator === 'void')) n = n.argument;
    else if (n.type === 'ChainExpression') n = n.expression;
    else if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && ['then', 'catch', 'finally'].includes(n.callee.property.name))
      n = n.callee.object;
    else if (n.type === 'CallExpression') return n;
    else return null;
  }
}

/** True when an if test reads import.meta (the entry guard). */
function readsImportMeta(node, sourceCode) {
  return /\bimport\.meta\b/.test(sourceCode.getText(node));
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'A script with exports runs its command only behind an import.meta entry guard.' },
    schema: [{ type: 'object', properties: { runners: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      sideEffect:
        '{{callee}}() runs at the top of a module with exports: importing it for one export runs the command too. Put it behind `if (startedAs(import.meta.url))` (startedAs is in plugin/scripts/orchestrator/lib/projectRoot.js).',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const runners = new Set(opt.runners);
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const hit = (expr) => {
      const call = baseCall(expr);
      const name = call && calleeName(call);
      return name && (SPAWN.has(name) || (runners.has(name) && call.callee.type === 'Identifier')) ? { call, name } : null;
    };
    return {
      Program(program) {
        const exports = program.body.some((s) => /^Export/.test(s.type));
        if (!exports) return;
        const check = (stmts) => {
          for (const s of stmts) {
            let found = null;
            if (s.type === 'ExpressionStatement') found = hit(s.expression);
            else if (s.type === 'VariableDeclaration') {
              for (const d of s.declarations) found ??= hit(d.init);
            } else if (s.type === 'ExportNamedDeclaration' && s.declaration?.type === 'VariableDeclaration') {
              for (const d of s.declaration.declarations) found ??= hit(d.init);
            } else if (s.type === 'IfStatement' && !readsImportMeta(s.test, sourceCode)) {
              check([s.consequent, s.alternate].filter(Boolean).flatMap((b) => (b.type === 'BlockStatement' ? b.body : [b])));
            } else if (s.type === 'BlockStatement') check(s.body);
            if (found) context.report({ node: found.call, messageId: 'sideEffect', data: { callee: found.name } });
          }
        };
        check(program.body);
      },
    };
  },
};
