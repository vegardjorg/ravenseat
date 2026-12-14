// LINT-RULES-2 (GitHub issue #6; was claudeFolderGate.test.ts): Claude Code's folder built from the home folder and
// '.claude' by hand. Claude Code's folder is RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then ~/.claude, and only
// lib/clients/claude/folder.js says so (claudeDir, claudeDirs). `path.join(home, '.claude', 'projects', ...)` missed
// CLAUDE_CONFIG_DIR: that is how the transcript readers found no agents.
//
// Reported, outside the files in `allow`: a call with an argument '.claude' (or '.claude/...') after an argument that
// is the home folder (os.homedir(), homedir(), a name starting with home), and a template string with the home folder
// followed by /.claude. A line that means the home folder's own .claude (not Claude's folder) carries
// `claude-folder-ok: <why>` in a comment on that line.
'use strict';

const path = require('node:path');

const DEFAULTS = { allow: ['plugin/scripts/orchestrator/lib/clients/claude/folder.js'] };
const DOT_CLAUDE = /^\.claude(?:[\\/]|$)/;

function isHome(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return /^home/i.test(node.name);
  if (node.type === 'MemberExpression') return !node.computed && node.property.type === 'Identifier' && /^home/i.test(node.property.name);
  if (node.type === 'CallExpression') {
    const c = node.callee;
    const name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed ? c.property.name : null;
    return name === 'homedir';
  }
  return false;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Claude Code\'s folder comes from lib/clients/claude/folder.js (claudeDir), never homedir + .claude.' },
    schema: [{ type: 'object', properties: { allow: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      home: 'The home folder joined with .claude misses CLAUDE_CONFIG_DIR (issue #6): use claudeDir() from lib/clients/claude/folder.js, or mark the home folder\'s own copy with `// claude-folder-ok: <why>`.',
    },
  },
  create(context) {
    const opt = { ...DEFAULTS, ...(context.options[0] ?? {}) };
    const rel = path.relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename()).split(path.sep).join('/');
    if (opt.allow.some((a) => rel === a || rel.endsWith(`/${a}`))) return {};
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const marked = (node) => sourceCode.lines[node.loc.start.line - 1].includes('claude-folder-ok:');
    const report = (node) => {
      if (!marked(node)) context.report({ node, messageId: 'home' });
    };
    return {
      CallExpression(node) {
        const args = node.arguments;
        const at = args.findIndex((a) => a.type === 'Literal' && typeof a.value === 'string' && DOT_CLAUDE.test(a.value));
        if (at > 0 && args.slice(0, at).some(isHome)) report(node);
      },
      TemplateLiteral(node) {
        node.expressions.forEach((e, i) => {
          if (isHome(e) && /^[\\/]+\.claude\b/.test(node.quasis[i + 1].value.cooked ?? '')) report(node);
        });
      },
    };
  },
};
