// =============================================================
// eslint-rules/client-for-host.mjs: clientFor() without an id only on the host surface (HN-0,
// plans/host-neutral-2026-12.md sections 0 and 3).
//
// clientFor() with no id (or with null, undefined or '') is the default client, ADAPTERS[0] = Claude
// (lib/clients/index.js clientFor). In the core that is a hidden "the host is Claude": a reader must name its client,
// with clientFor(currentHost()) or lib/hostSession.js hostClient() for the host's own session (form H), source(row) for a
// stored row or attempt (form S), worker(task.client) for a task, or take the adapter as a parameter (form P). Only
// Claude Code's own surface (form C) may ask for the default: the hook entry scripts (hook-*.mjs at the orchestrator
// top), its status line (statusline.mjs) and the adapters themselves (lib/clients/).
//
// The rule sees the call written straight (clientFor(), C.clientFor(), require(...).clientFor(), C?.clientFor(),
// C['clientFor']()), with an empty id (undefined, null, '', ``, void 0), through .call/.apply, and under another name
// (destructured, imported as, assigned or bound). Known limits: names are tracked per file, not per scope; a value the
// rule cannot read (a variable, a spread, Reflect.apply, a name passed through a function) is left alone.
//
// BASELINE: the core files that still ask for the default on BASELINE_DATE, each with its count and the follow-up task
// that gives it an id. A file over its count reports every call (a new one cannot hide behind an old one). The list
// only shrinks: the follow-up task lowers or removes its entry.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { repoPath } from './no-spawn-in-unit-tests.mjs';

const NAME = 'clientFor';
const ORCH = 'plugin/scripts/orchestrator';

/** The host surface (form C): the only repo paths where clientFor() without an id is allowed. */
const HOST_SURFACE = [new RegExp(`^${ORCH}/hook-[^/]+\\.mjs$`), new RegExp(`^${ORCH}/statusline\\.mjs$`), new RegExp(`^${ORCH}/lib/clients/`)];

/** Is this repo path (forward slashes) on the host surface? Pure. */
export function allowedPath(p) {
  return HOST_SURFACE.some((re) => re.test(String(p)));
}

/** The date the baseline was taken (main 5d1aac1be, after HN-3a, HN-3b and HN-4). */
export const BASELINE_DATE = '2026-12-19';
const at = (calls, task) => ({ calls, task });
/**
 * The core files that still call clientFor() without an id, with the count and the follow-up task. HN-6 owns the
 * usage and quota readers; HN-10 (proposed by HN-0) the rest: the form P defaults (an injected adapter that defaults to
 * the default client instead of hostSession.hostClient()), the form S fallbacks when no row or attempt is given, and
 * the default mission addendum.
 */
export const BASELINE = {
  [`${ORCH}/lib/approvalWait.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/awayMode.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/contextGuard.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/eventRows.js`]: at(2, 'HN-10'),
  [`${ORCH}/lib/eventStatistics.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/fixRound.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/logic/external.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/rateLimits.js`]: at(1, 'HN-6'),
  [`${ORCH}/lib/readFirstReminder.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/timeCost.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/toolTrouble.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/trackActivity.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/trackGuard.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/trackSpin.js`]: at(1, 'HN-10'),
  [`${ORCH}/lib/usageLimit.js`]: at(1, 'HN-6'),
  [`${ORCH}/lib/userHookPowers.js`]: at(1, 'HN-10'),
  [`${ORCH}/missionText.js`]: at(1, 'HN-10'),
};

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
const keyName = (prop) =>
  prop.type !== 'Property' ? null : !prop.computed && prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? String(prop.key.value) : null;

/** An argument clientFor reads as "no id": undefined, null, '', ``, void x, or a hole in an array. */
function emptyId(a) {
  if (a == null) return true; // a hole: [ , x]
  if (a.type === 'Identifier') return a.name === 'undefined';
  if (a.type === 'Literal') return a.value === '' || a.raw === 'null';
  if (a.type === 'TemplateLiteral') return a.expressions.length === 0 && a.quasis[0].value.cooked === '';
  return a.type === 'UnaryExpression' && a.operator === 'void';
}

/** An argument list that passes no id: empty, or an empty id first. */
const noId = (args) => args.length === 0 || emptyId(args[0]);

const MESSAGES = {
  bare:
    'clientFor() without an id is the default client (Claude), not the host and not this row\'s client. Pass an id: currentHost() (lib/hostSession.js hostClient) for the host\'s own session, source(row) for a stored row or attempt, worker(task.client) for a task, or take the adapter as a parameter. Without an id only hook-*.mjs, statusline.mjs and lib/clients/ (plans/host-neutral-2026-12.md).',
  overBaseline:
    'This file has {{count}} clientFor() calls without an id; the dated allow list (eslint-rules/client-for-host.mjs BASELINE, follow-up {{task}}) grants {{max}}. Pass an id instead of adding a call.',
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
    const names = new Set([NAME]);
    const calls = [];

    /** clientFor itself: the name or one of its aliases, or a member named clientFor. */
    const isRef = (n) => {
      n = unwrap(n);
      return (n?.type === 'Identifier' && names.has(n.name)) || propName(n) === NAME;
    };
    /** A value that is clientFor under another name: the function itself, or bound with no id. */
    const isAliasSource = (n) => {
      n = unwrap(n);
      if (isRef(n)) return true;
      return n?.type === 'CallExpression' && propName(n.callee) === 'bind' && isRef(unwrap(n.callee).object) && noId(n.arguments.slice(1));
    };
    const addPattern = (pattern) => {
      if (pattern?.type !== 'ObjectPattern') return;
      for (const prop of pattern.properties) {
        if (keyName(prop) !== NAME) continue;
        const v = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
        if (v.type === 'Identifier') names.add(v.name);
      }
    };
    /** Does this call ask for the default client? */
    const isBare = (call) => {
      const callee = unwrap(call.callee);
      if (isRef(callee)) return noId(call.arguments);
      const how = propName(callee);
      if (!isRef(callee.object)) return false;
      if (how === 'call') return noId(call.arguments.slice(1));
      if (how === 'apply') {
        const list = call.arguments[1];
        if (list === undefined || emptyId(list)) return true;
        return list.type === 'ArrayExpression' && noId(list.elements);
      }
      return false;
    };

    return {
      VariableDeclarator(n) {
        if (n.id.type === 'Identifier' && n.init && isAliasSource(n.init)) names.add(n.id.name);
        addPattern(n.id);
      },
      AssignmentExpression(n) {
        if (n.operator !== '=') return;
        if (n.left.type === 'Identifier' && isAliasSource(n.right)) names.add(n.left.name);
        addPattern(n.left);
      },
      ImportSpecifier(n) {
        const imported = n.imported.type === 'Identifier' ? n.imported.name : n.imported.value;
        if (imported === NAME) names.add(n.local.name);
      },
      CallExpression(n) {
        calls.push(n);
      },
      // At the end, so an alias declared after its use (var hoisting) is known.
      'Program:exit'() {
        const hits = calls.filter(isBare);
        if (hits.length === 0) return;
        const granted = context.options[0]?.baseline?.[file];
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
