// =============================================================
// eslint-rules/client-for-host.mjs: clientFor() without an id only on the host surface (HN-0,
// plans/host-neutral-2026-12.md sections 0 and 3).
//
// clientFor() with no id (or with null, undefined or '') is the default client, ADAPTERS[0] = Claude
// (lib/clients/index.js clientFor). In the core that is a hidden "the host is Claude": a reader must name its client,
// with clientFor(currentHost()) or lib/hostSession.js hostClient() for the host's own session (form H), source(row) for a
// stored row or attempt (form S), worker(task.client) for a task, or take the adapter as a parameter (form P, whose
// default is lib/clients/hookSurface.js hookClient(), the client whose hooks call the library). Only
// Claude Code's own surface (form C) may ask for the default: the hook entry scripts (hook-*.mjs at the orchestrator
// top), its status line (statusline.mjs) and the adapters themselves (lib/clients/).
//
// One rule closes the class (fix round 1): outside the host surface every reference to clientFor (the name, a name it
// was destructured or imported into, or a member named clientFor, also C['clientFor']) is reported, unless it is the
// callee of a direct call whose first argument is an id: present, not a spread and not an empty literal (undefined,
// null, '', ``, void x). So a use as a value (bind, call, apply, map, a default, an alias, an object property) is
// reported without listing each shape. A pattern counts wherever it stands (a declaration, an assignment, a parameter, a
// loop, nested), and a renamed local is followed in its own scope only (HOST-AUDIT-FIX-2). The name in a string
// (Reflect.get(C, 'clientFor')) and a re-export (export { clientFor as cf } from ...) are uses as a value too.
//
// Two more ways to the same default (KS-S68):
//   - worker(), host() and execution() of lib/clients/index.js hand a missing id to clientFor. The names are common
//     words, so only a direct call without an id is reported. worker(null) passes: there null says "a task without a
//     client" on purpose (missionText.js defaultAddendum).
//   - hookClient() (lib/clients/hookSurface.js) is the client whose hooks call the library. Only the hook libraries in
//     HOOK_LIBRARIES may name it; anywhere else it would treat the host as Claude again.
//
// Known limits: an id in a variable is trusted (clientFor(currentHost()), clientFor(o.client)); it may be undefined at
// run time. A key only known at run time (C[k](), Object.values(C)) is not seen.
//
// BASELINE: the core files that still ask for the default on BASELINE_DATE, each with its count and the follow-up task
// that gives it an id. A file over its count reports every call (a new one cannot hide behind an old one), and one under
// its count is reported until the entry is lowered. The list only shrinks, and is empty since HN-6.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { repoPath } from './no-spawn-in-unit-tests.mjs';

const NAME = 'clientFor';
const HOOK = 'hookClient';
/** lib/clients/index.js functions that hand a missing id on to clientFor. */
const WRAPPERS = new Set(['worker', 'host', 'execution']);
const ORCH = 'plugin/scripts/orchestrator';

/** The host surface (form C): the only repo paths where clientFor() without an id is allowed. */
const HOST_SURFACE = [new RegExp(`^${ORCH}/hook-[^/]+\\.mjs$`), new RegExp(`^${ORCH}/statusline\\.mjs$`), new RegExp(`^${ORCH}/lib/clients/`)];

/** Is this repo path (forward slashes) on the host surface? Pure. */
export function allowedPath(p) {
  return HOST_SURFACE.some((re) => re.test(String(p)));
}

/** The hook libraries (form P) whose default adapter is hookClient(), the list in lib/clients/hookSurface.js. */
export const HOOK_LIBRARIES = ['approvalWait', 'awayMode', 'contextGuard', 'eventRows', 'rateLimits', 'readFirstReminder', 'toolTrouble', 'trackGuard', 'usageLimit', 'userHookPowers'].map(
  (n) => `${ORCH}/lib/${n}.js`,
);

/** The date the baseline was last taken. */
export const BASELINE_DATE = '2026-12-22';
/**
 * The core files that still call clientFor() without an id: { '<repo path>': { calls, task } }, the count and the
 * follow-up task. Empty: HN-10 and HN-6 gave every one an id or hookClient().
 */
export const BASELINE = {};

/** The node under a ChainExpression (a?.b, a?.()). */
const unwrap = (n) => (n?.type === 'ChainExpression' ? n.expression : n);

/** The name of a member's property when it is static (a.b, a['b'], a[`b`]), else null. */
function propName(n) {
  n = unwrap(n);
  if (n?.type !== 'MemberExpression') return null;
  const p = n.property;
  if (!n.computed && p.type === 'Identifier') return p.name;
  if (p.type === 'Literal' && typeof p.value === 'string') return p.value;
  if (p.type === 'TemplateLiteral' && p.expressions.length === 0) return p.quasis[0].value.cooked;
  return null;
}

/** A key's static name in an object pattern ({ clientFor: x }, { 'clientFor': x }), else null. */
function keyName({ key, computed }) {
  if (!computed && key.type === 'Identifier') return key.name;
  if (key.type === 'Literal') return String(key.value);
  return key.type === 'TemplateLiteral' && key.expressions.length === 0 ? key.quasis[0].value.cooked : null;
}

/** The name in an import or export specifier: a plain name or a string. */
const specifierName = (n) => (n.type === 'Identifier' ? n.name : n.value);

/** An argument clientFor reads as "no id": undefined, null, '', ``, void x. */
function emptyId(a) {
  if (a.type === 'Identifier') return a.name === 'undefined';
  if (a.type === 'Literal') return a.value === '' || a.raw === 'null';
  if (a.type === 'TemplateLiteral') return a.expressions.length === 0 && a.quasis[0].value.cooked === '';
  return a.type === 'UnaryExpression' && a.operator === 'void';
}

/** An argument list that passes an id: a first argument that is no spread and no empty literal. */
const hasId = (args) => args.length > 0 && args[0].type !== 'SpreadElement' && !emptyId(args[0]);

const MESSAGES = {
  bare:
    'clientFor() without an id (or clientFor used as a value, where no one can see the id) is the default client (Claude), not the host and not this row\'s client. Pass an id: currentHost() (lib/hostSession.js hostClient) for the host\'s own session, source(row) for a stored row or attempt, worker(task.client) for a task, or take the adapter as a parameter. Without an id only hook-*.mjs, statusline.mjs and lib/clients/ (plans/host-neutral-2026-12.md).',
  overBaseline:
    'This file has {{count}} clientFor() calls without an id; the dated allow list (eslint-rules/client-for-host.mjs BASELINE, follow-up {{task}}) grants {{max}}. Pass an id instead of adding a call.',
  staleBaseline:
    'This file has {{count}} clientFor() call(s) without an id, under its allow list count of {{max}}: lower or remove its entry (eslint-rules/client-for-host.mjs BASELINE), so a new call cannot take the free place.',
  wrapper:
    '{{name}}() without an id is the default client (Claude), not the host. Pass an id: host(currentHost()), worker(task.client), execution(id).',
  hook: 'hookClient() is the client whose hooks call the library, not the host. Only the hook libraries (eslint-rules/client-for-host.mjs HOOK_LIBRARIES) use it; here, pass an id to clientFor() or take the adapter as a parameter.',
};

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'clientFor() without an id only on the host surface (hook-*.mjs, statusline.mjs, lib/clients/)' },
    schema: [
      {
        type: 'object',
        properties: {
          baseline: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              properties: { calls: { type: 'integer', minimum: 1 }, task: { type: 'string' } },
              required: ['calls', 'task'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: MESSAGES,
  },
  create(context) {
    const file = repoPath(context);
    if (allowedPath(file)) return {};
    const hookLibrary = HOOK_LIBRARIES.includes(file);
    const followed = (name) => name === NAME || WRAPPERS.has(name) || (name === HOOK && !hookLibrary);
    // The identifiers a followed name was destructured or imported into -> that name (their variables are resolved at
    // the end).
    const aliases = new Map();
    const hits = [];

    /** A use of `name` as a value: a wrapper's name is a common word, so only its calls are judged. */
    const asValue = (node, name) => {
      if (name === NAME) hits.push(node);
      else if (name === HOOK) context.report({ node, messageId: 'hook' });
    };
    /** A reference to clientFor or a wrapper is fine as the callee of a direct call that passes an id; hookClient never. */
    const check = (node, name) => {
      // (C?.host)(): the callee is the optional chain around the name
      const callee = node.parent?.type === 'ChainExpression' ? node.parent : node;
      const call = callee.parent;
      const args = call?.type === 'CallExpression' && call.callee === callee ? call.arguments : null;
      if (name === HOOK || !args) return asValue(node, name);
      if (hasId(args)) return;
      if (name === NAME) hits.push(node);
      else if (name !== 'worker' || args[0]?.raw !== 'null') context.report({ node, messageId: 'wrapper', data: { name } });
    };
    /** The followed name behind a reference (by name for clientFor, or a variable it was put into), else undefined. */
    const tracker = (scopes) => {
      const vars = new Map();
      const loose = new Map();
      for (const scope of scopes) {
        for (const v of scope.variables) for (const i of v.identifiers) if (aliases.has(i)) vars.set(v, aliases.get(i));
        for (const ref of scope.references) {
          const name = aliases.get(ref.identifier);
          if (name) ref.resolved ? vars.set(ref.resolved, name) : loose.set(ref.identifier.name, name);
        }
      }
      return ({ identifier, resolved }) => (identifier.name === NAME ? NAME : resolved ? vars.get(resolved) : loose.get(identifier.name));
    };
    return {
      // { clientFor: x } in any pattern. A target that is no plain name (a nested pattern, a member) is a use as a value.
      'ObjectPattern > Property'(n) {
        const name = keyName(n);
        if (!followed(name)) return;
        const v = n.value.type === 'AssignmentPattern' ? n.value.left : n.value;
        if (v.type === 'Identifier') aliases.set(v, name);
        else asValue(v, name);
      },
      ImportSpecifier(n) {
        const name = specifierName(n.imported);
        if (followed(name)) aliases.set(n.local, name);
      },
      // export { clientFor as cf } from ...: another file then calls it under a name this rule does not know.
      'ExportNamedDeclaration[source] > ExportSpecifier'(n) {
        const name = specifierName(n.local);
        if (followed(name)) asValue(n, name);
      },
      // Reflect.get(C, 'clientFor'), const k = 'clientFor'. A key and a member name are read above.
      Literal(n) {
        const p = n.parent;
        const isKey = (p.type === 'Property' && p.key === n) || (p.type === 'MemberExpression' && p.property === n) || /Specifier$/.test(p.type);
        if ((n.value === NAME || n.value === HOOK) && !isKey && followed(n.value)) asValue(n, n.value);
      },
      MemberExpression(n) {
        const name = propName(n);
        if (followed(name)) check(n, name);
      },
      // At the end, so every local name is known: each read of one is checked (a write, the destructuring itself, is not).
      'Program:exit'() {
        const { scopes } = context.sourceCode.scopeManager;
        const nameOf = tracker(scopes);
        for (const scope of scopes)
          for (const ref of scope.references) {
            const name = ref.isRead() ? nameOf(ref) : undefined;
            if (name) check(ref.identifier, name);
          }
        const granted = context.options[0]?.baseline?.[file];
        if (granted && hits.length < granted.calls)
          context.report({ loc: { line: 1, column: 0 }, messageId: 'staleBaseline', data: { count: hits.length, max: granted.calls } });
        if (granted && hits.length <= granted.calls) return;
        for (const node of hits) {
          if (granted) context.report({ node, messageId: 'overBaseline', data: { count: hits.length, max: granted.calls, task: granted.task } });
          else context.report({ node, messageId: 'bare' });
        }
      },
    };
  },
};

// ESLint keys its cache on the plugin's name@version: a hash of this file, so `eslint --cache` drops old results.
const VERSION = `0.0.0-${crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12)}`;

export const plugin = { meta: { name: 'client-for-host', version: VERSION }, rules: { 'no-bare-client-for': rule } };

/** The flat-config block for eslint.config.js (loaded with import(), as no-spawn-in-unit-tests.mjs): the plugin code. */
export const configs = [
  {
    files: ['plugin/**/*.{js,mjs,cjs}'],
    ignores: ['**/__tests__/**'],
    plugins: { 'client-for-host': plugin },
    rules: { 'client-for-host/no-bare-client-for': ['error', { baseline: BASELINE }] },
  },
];

export default rule;
