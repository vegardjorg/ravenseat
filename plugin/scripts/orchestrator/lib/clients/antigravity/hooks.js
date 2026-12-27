// =============================================================
// clients/antigravity/hooks.js: Antigravity's hook payload in the queue's names, and the answers in Antigravity's
// shapes (the counterpart of lib/clients/claude/hookInput.js).
//
//   read(raw)          the documented camelCase payload (hookEventName, conversationId, cwd, toolCall {id, name, args},
//                      ...) as one normalized input; an unknown event, or a missing conversationId or cwd, throws
//   deny/ask/forceAsk  PreToolUse decisions; deny on PreInvocation/PostInvocation terminates with a user message
//   decision           the PreToolUse encoder; an automatic 'allow' is not implemented on purpose (a hook only denies,
//                      asks or defers, it never widens what the client allows)
//   context, message   a systemMessage step on SessionStart/PreInvocation/PostInvocation (message: shown to the owner
//                      only, not sent to the model)
//   block              keeps the agent running on Stop (Antigravity's Stop answer is decision: "continue")
//   evaluate           checks the payload's conversationId against the trusted run context and its role, then asks
//                      the policy callback (./policy.js) and encodes its answer
// Fails closed: anything it does not understand throws, and the bridge (./bridge.cjs) turns a throw into exit 2.
// Wired by ravenseat setup --client antigravity --apply (./bridge.cjs); seen at work in real runs of agy 1.6.4. Pure.
// Tested in lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const { HOOK_EVENTS } = require('./facts.js');
const TOOL_PATHS = require('./toolPaths.js');

const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);
const INJECTABLE_EVENTS = new Set(['SessionStart', 'PreInvocation', 'PostInvocation']);
/**
 * The agent roles ./index.js dispatches, in one place (AG-SEC-1, audit P0: ALLOWED_ROLES had 5 roles while index.js
 * sent 14, so 11 of them threw "Unknown run role" on every hook event). Read-only roles get Workspace inherit and no
 * write tools; writing roles get write tools and a shared workspace. index.js takes both lists from here.
 */
const READ_ONLY_ROLES = new Set([
  'triage',
  'ask',
  'reviewer',
  'reviewer-security',
  'reviewer-tests',
  'reviewer-gap',
  'reviewer-design',
  'reviewer-docs',
  'reviewer-challenger',
  'reviewer-area',
  'reviewer-light',
]);
const WRITING_ROLES = new Set(['track', 'track-d', 'researcher']);
/**
 * The run roles a trusted run context may carry: every dispatched role, the orchestrator and a helper session (an
 * unknown one is refused, never treated as the orchestrator).
 */
const ALLOWED_ROLES = new Set(['orchestrator', 'helper', ...WRITING_ROLES, ...READ_ONLY_ROLES]);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value;
}

function nonempty(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

const str = (v) => (typeof v === 'string' && v ? v : null);
const int = (v) => (Number.isSafeInteger(v) ? v : null);

/**
 * The top-level conversation a subagent belongs to, or null in the top-level conversation itself. The hooks doc: "In a
 * subagent, this is the ID of the top-level conversation it belongs to". A client that sends none, or an empty one, says
 * nothing about a parent; a value that is no string throws (fail closed).
 */
function rootOf(raw) {
  const root = raw?.rootConversationId;
  if (root === undefined || root === null || root === '') return null;
  const id = nonempty(root, 'rootConversationId');
  return id === raw.conversationId ? null : id;
}

/**
 * The normalized hook input. Fails closed on an unknown event or a missing conversationId/cwd; it never decides a role.
 * @param {Record<string, unknown>} raw the hook's stdin JSON
 */
function read(raw) {
  object(raw, 'hook input');
  const event = nonempty(raw.hookEventName, 'hookEventName');
  if (!HOOK_EVENTS.includes(event)) throw new Error(`Unsupported Antigravity hook event: ${event}`);
  const conversationId = nonempty(raw.conversationId, 'conversationId');
  const cwd = nonempty(raw.cwd, 'cwd');

  let tool = { id: null, name: null, input: null, paths: [], bypassSandbox: false, error: null };
  if (TOOL_EVENTS.has(event)) {
    const tc = object(raw.toolCall, 'toolCall');
    const name = nonempty(tc.name, 'toolCall.name');
    const args = object(tc.args, 'toolCall.args');
    tool = {
      id: str(tc.id),
      name,
      input: args,
      paths: TOOL_PATHS.targets(name, args, cwd),
      // Fix round 1 (security M4): any value but a missing one or false counts as a bypass ('true', 1 ...), fail closed.
      bypassSandbox: !(args.BypassSandbox === undefined || args.BypassSandbox === null || args.BypassSandbox === false),
      error: str(raw.error),
    };
  }

  return {
    client: 'antigravity',
    event,
    session: conversationId,
    conversationId,
    rootConversationId: rootOf(raw),
    cwd,
    workspacePaths: Array.isArray(raw.workspacePaths) ? raw.workspacePaths.filter((p) => typeof p === 'string') : [],
    transcript: str(raw.transcriptPath),
    artifactDir: str(raw.artifactDirectoryPath),
    model: str(raw.modelName),
    lastUserInput: typeof raw.lastUserInput === 'string' ? raw.lastUserInput : null,
    stepIdx: int(raw.stepIdx),
    invocationNum: int(raw.invocationNum),
    initialNumSteps: int(raw.initialNumSteps),
    executionNum: int(raw.executionNum),
    terminationReason: str(raw.terminationReason),
    fullyIdle: raw.fullyIdle === true,
    continuationActive: raw.continuationActive === true,
    error: str(raw.error),
    // Antigravity names conversations by conversationId, not agent_id/agent_type.
    agent: { id: null, type: null, transcript: null },
    tool,
  };
}

/** A hard block on PreToolUse, or a stop with a user message on PreInvocation/PostInvocation. */
function deny(event, reason) {
  nonempty(reason, 'reason');
  if (event === 'PreToolUse') return { decision: 'deny', reason };
  if (event === 'PreInvocation' || event === 'PostInvocation') {
    return { injectSteps: [{ errorMessage: { userMessage: reason } }], terminationBehavior: 'terminate' };
  }
  throw new Error(`Denial is not supported for Antigravity hook event ${event}`);
}

/** Ask the owner on PreToolUse (Antigravity's "Always Allow" cache can answer it). */
function ask(event, reason) {
  nonempty(reason, 'reason');
  if (event !== 'PreToolUse') throw new Error(`Permission ask is only supported for PreToolUse (got ${event})`);
  return { decision: 'ask', reason };
}

/** Always ask the owner on PreToolUse, past any cached "Always Allow" (owner approvals: push, --by owner). */
function forceAsk(event, reason) {
  nonempty(reason, 'reason');
  if (event !== 'PreToolUse') throw new Error(`force_ask is only supported for PreToolUse (got ${event})`);
  return { decision: 'force_ask', reason };
}

/** The PreToolUse decision for a value. 'allow' throws: a hook here never widens what the client allows. */
function decision(event, value, reason) {
  if (value === 'deny') return deny(event, reason);
  if (value === 'ask') return ask(event, reason);
  if (value === 'force_ask') return forceAsk(event, reason);
  if (value === 'defer') return {};
  throw new Error('Automatic allow decisions are intentionally not implemented');
}

/** A systemMessage step on SessionStart, PreInvocation or PostInvocation. */
function context(event, text, { userMarkdown } = {}) {
  if (!INJECTABLE_EVENTS.has(event)) throw new Error(`Context injection is not supported for Antigravity hook event ${event}`);
  nonempty(text, 'context');
  const systemMessage = userMarkdown
    ? { systemMessage: text, metadata: { user_markdown: nonempty(userMarkdown, 'userMarkdown') } }
    : { systemMessage: text };
  return { injectSteps: [{ systemMessage }] };
}

/** The systemMessage text of an answer built by context(), or undefined. */
function contextOf(answer) {
  const step = answer?.injectSteps?.find((s) => s && typeof s.systemMessage?.systemMessage === 'string');
  return step?.systemMessage?.systemMessage;
}

/** Markdown shown to the owner only (an empty systemMessage with metadata.user_markdown, per the hooks doc). */
function message(text) {
  nonempty(text, 'message');
  return { injectSteps: [{ systemMessage: { systemMessage: '', metadata: { user_markdown: text } } }] };
}

/** Keep the agent running on Stop. */
function block(reason, event) {
  nonempty(reason, 'reason');
  if (event !== 'Stop') throw new Error('block requires Stop event in Antigravity');
  return { decision: 'continue', reason };
}

/** Antigravity has no status line channel. */
function status() {
  return null;
}

/**
 * The answer to one raw hook payload: the conversationId must be the trusted run context's session and the role a
 * known one, then the policy decides.
 * @param {Record<string, unknown>} raw
 * @param {{ policy: (input: object, ctx: object) => object|Promise<object>, runContext: Record<string, unknown> }} o
 */
async function evaluate(raw, { policy, runContext }) {
  const input = read(raw);
  if (typeof policy !== 'function') throw new TypeError('A policy callback is required');
  object(runContext, 'runContext');
  if (runContext.client !== 'antigravity' || runContext.session !== input.session) {
    throw new Error('Hook conversationId does not match trusted runContext');
  }
  if (!ALLOWED_ROLES.has(runContext.role)) throw new Error(`Unknown run role: ${runContext.role}`);

  const result = object(await policy(input, Object.freeze({ ...runContext })), 'policy result');
  switch (result.kind) {
    case 'pass':
      return {};
    case 'deny':
    case 'terminate':
      return deny(input.event, result.reason);
    case 'ask':
      return ask(input.event, result.reason);
    case 'force_ask':
      return forceAsk(input.event, result.reason);
    case 'context':
      return context(input.event, result.text, { userMarkdown: result.userMarkdown });
    case 'message':
      if (!INJECTABLE_EVENTS.has(input.event)) throw new Error(`User message injection is not supported for ${input.event}`);
      return message(result.text);
    case 'block':
      return block(result.reason, input.event);
    default:
      throw new Error(`Unknown policy decision: ${result.kind}`);
  }
}

module.exports = {
  EVENTS: HOOK_EVENTS,
  ALLOWED_ROLES,
  READ_ONLY_ROLES,
  WRITING_ROLES,
  rootOf,
  read,
  deny,
  ask,
  forceAsk,
  decision,
  context,
  contextOf,
  message,
  block,
  status,
  evaluate,
};
