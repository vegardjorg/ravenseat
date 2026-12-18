// LINT-RULES-2 (ARK-1 T3, architecture review A1b/A2; was part 2 of networkTimeLimits.test.ts): a synchronous child that
// talks to the network or runs a shell, with no time limit. One that never answers (gh waiting on a login, a fetch on a
// dead remote, a hung evidence command) holds the merge or the watch for ever. The fixes: gh through cli/ghRun.mjs
// ghSpawn, git fetch/push through gitRemote, the QA evidence command through lib/treeRun.js runBounded, each with a cap.
//
// Reported: spawnSync / execFileSync / execSync with no `timeout` in its options object, when the command is a network
// or shell one: a literal command in `commands` (gh, curl, npm, ...), git with a literal subcommand in `gitRemote`
// (fetch, push, pull, clone, ls-remote), `shell: true`, or any execSync (always a shell). Also a call of a git helper
// (`gitHelpers`: git, gitRun, runGit) whose argument array starts with a remote subcommand: use gitRemote.
// Options written as hiddenStart({...}) are read as the object inside (LINT-GUARD-2).
// Not reported: async spawn (it does not block), an options value that is not an object literal or has a spread (the
// caller decides), a local git or node child (they end), and the bounded helpers themselves (`helpers`).
'use strict';

const DEFAULTS = {
  commands: ['gh', 'curl', 'wget', 'npm', 'npx', 'claude', 'ssh'],
  gitRemote: ['fetch', 'push', 'pull', 'clone', 'ls-remote'],
  gitHelpers: ['git', 'gitRun', 'runGit'],
  helpers: ['runBounded', 'ghSpawn', 'gitRemote'],
};
const SYNC = new Set(['spawnSync', 'execFileSync', 'execSync']);

function calleeName(call) {
  const c = call.callee;
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') return c.property.name;
  return null;
}

const str = (n) => (n?.type === 'Literal' && typeof n.value === 'string' ? n.value : null);

function prop(obj, name) {
  return obj.properties.find((p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === name);
}

/**
 * The name a call's callee is read by for hiddenStart: a plain or dotted name, also a computed member with a fixed
 * string (hw['hiddenStart'], hw[`hiddenStart`]), through an optional call (hw?.hiddenStart) or a comma expression
 * ((0, hw.hiddenStart)) (cicd-RV109, review KS-S53 security L1). Known limit: an alias (const hs = hw.hiddenStart)
 * is a call the caller decides, as a variable is.
 */
function hiddenStartName(call) {
  let c = call.callee;
  if (c.type === 'SequenceExpression') c = c.expressions[c.expressions.length - 1];
  if (c.type === 'ChainExpression') c = c.expression;
  if (c.type === 'Identifier') return c.name;
  if (c.type !== 'MemberExpression') return null;
  if (!c.computed) return c.property.type === 'Identifier' ? c.property.name : null;
  const p = c.property;
  if (p.type === 'TemplateLiteral' && p.expressions.length === 0) return p.quasis[0].value.cooked;
  return str(p);
}

/**
 * LINT-GUARD-2: the options as written. A direct hiddenStart({...}) (lib/hideWindows.cjs, it adds windowsHide and env
 * only) stands for the object inside it, and hiddenStart() for an empty one; hiddenStart(name) stays a variable.
 */
function optionsOf(node) {
  const call = node?.type === 'ChainExpression' ? node.expression : node;
  if (call?.type !== 'CallExpression' || hiddenStartName(call) !== 'hiddenStart') return node;
  const inner = call.arguments[0];
  if (inner == null) return { type: 'ObjectExpression', properties: [] };
  return inner;
}

/** The name of the function a node sits in (a declaration, or a const set to a function). */
function enclosingNames(node) {
  const names = [];
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'FunctionDeclaration' && n.id) names.push(n.id.name);
    if ((n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') && n.parent?.type === 'VariableDeclarator' && n.parent.id.type === 'Identifier')
      names.push(n.parent.id.name);
  }
  return names;
}

/** The first literal subcommand in a git argument array (after -C <dir> / -c <k=v>), or null. */
function gitSub(arr) {
  if (arr?.type !== 'ArrayExpression') return null;
  for (let i = 0; i < arr.elements.length; i++) {
    const e = arr.elements[i];
    if (e?.type === 'SpreadElement') continue;
    const s = str(e);
    if (s === '-C' || s === '-c') {
      i++;
      continue;
    }
    if (s == null) return null;
    if (s.startsWith('-')) continue;
    return s;
  }
  return null;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'A synchronous network or shell child has a time limit (or goes through ghSpawn, gitRemote, runBounded).' },
    schema: [
      {
        type: 'object',
        properties: {
          commands: { type: 'array', items: { type: 'string' } },
          gitRemote: { type: 'array', items: { type: 'string' } },
          gitHelpers: { type: 'array', items: { type: 'string' } },
          helpers: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      unbounded: '{{callee}}({{what}}) has no timeout: a child that never answers holds this command for ever. Give it a timeout, or use ghSpawn (cli/ghRun.mjs), gitRemote or runBounded (lib/treeRun.js).',
      helper: '{{callee}}([\'{{sub}}\', ...]) talks to the remote with no time limit: use gitRemote (a capped git call).',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const commands = new Set(opt.commands);
    const gitRemote = new Set(opt.gitRemote);
    const gitHelpers = new Set(opt.gitHelpers);
    const helpers = new Set(opt.helpers);
    return {
      CallExpression(node) {
        const callee = calleeName(node);
        if (gitHelpers.has(callee) && node.callee.type === 'Identifier') {
          const sub = gitSub(node.arguments[0]);
          if (sub && gitRemote.has(sub)) {
            const o = optionsOf(node.arguments[1]);
            const bounded = o?.type === 'ObjectExpression' ? o.properties.some((p) => p.type === 'SpreadElement') || prop(o, 'timeout') : o != null;
            if (!bounded && !enclosingNames(node).some((n) => helpers.has(n))) context.report({ node, messageId: 'helper', data: { callee, sub } });
          }
          return;
        }
        if (!SYNC.has(callee)) return;
        const [cmd, second, third] = node.arguments;
        const args = second?.type === 'ArrayExpression' ? second : null;
        const options = optionsOf(callee === 'execSync' ? second : args ? third : second);
        if (options && options.type !== 'ObjectExpression') return; // a variable: the caller decides
        if (options && (options.properties.some((p) => p.type === 'SpreadElement') || prop(options, 'timeout'))) return;
        const name = str(cmd);
        const shell = options && prop(options, 'shell');
        const network =
          callee === 'execSync' ||
          (shell && !(shell.value.type === 'Literal' && shell.value.value === false)) ||
          (name != null && commands.has(name)) ||
          (name === 'git' && gitRemote.has(gitSub(args) ?? ''));
        if (!network) return;
        if (enclosingNames(node).some((n) => helpers.has(n))) return;
        const what = name != null ? `'${name}'${name === 'git' ? `, ['${gitSub(args)}', ...]` : ''}` : 'a shell command';
        context.report({ node, messageId: 'unbounded', data: { callee, what } });
      },
    };
  },
};
