// =============================================================
// clients/codex/hooks.js: the Codex hook payload codec (CX-INT-1, from plans/codex-adapter-prototype/hooks.js, read
// line by line). Build plan B6: "a Codex reader for input and answers behind the existing hook contract".
//
// read(raw) turns a Codex hook payload into one normalized input (event, session, turn, agent, tool, the patch targets);
// deny/ask/context/block/message build the answer Codex expects; evaluate(raw, { policy, runContext }) checks that the
// payload belongs to the trusted run (same session, same agent, a known role) and turns the policy's domain decision
// into that answer.
//
// Rules kept from the prototype on purpose:
//   - a missing identity is never promoted to the owner: an unknown role, session or agent throws;
//   - there is no automatic allow: decision('allow') throws, a policy can only pass (no answer), deny, ask or add context;
//   - PreToolUse cannot open a Codex approval, and an empty answer on PermissionRequest would leave the question to
//     Codex's own prompt, which knows nothing of the queue's rules (CDX-HOST-1). So `ask` is a deny on both, with what the
//     owner can do.
//
// NOT VERIFIED against an installed Codex (plans/codex-orchestrator-build-plan-2026-12-07.md A3): the event names, the
// payload fields (hook_event_name, session_id, turn_id, agent_id, tool_name, tool_input.command for apply_patch) and the
// answer shapes come from the prototype's reading of the Codex hook docs (7 Dec 2026). A payload that does not match
// throws, so a wrong guess fails closed in ./bridge.cjs.
//
// Registered by `ravenseat setup --client codex --apply` (./bridge.cjs with ./policyCodex.js); not tried in a real run, so
// the registry's readiness values stay false. Pure, no I/O. Tested in lib/__tests__/clientCodexHooks.test.ts.
// =============================================================
'use strict';

const PATCH = require('./patchPaths.js');

/** The hook events the codec accepts. Anything else throws. */
const EVENTS = Object.freeze([
  'SessionStart',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PreCompact',
  'PostCompact',
  'UserPromptSubmit',
  'PreModelRequest',
  'PostModelRequest',
]);
const TOOL_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse']);
/** The events an answer may add context to. */
const CONTEXT_EVENTS = new Set([
  'SessionStart',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'PreToolUse',
  'PostToolUse',
  'PreCompact',
  'PostCompact',
  'UserPromptSubmit',
]);
/** The roles a trusted run context may carry. The owner is never one of them. */
const ROLES = Object.freeze(['orchestrator', 'track', 'reviewer']);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value;
}

function nonempty(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new TypeError(`${label} must be a nonempty string`);
  return value;
}

/** Decode one hook payload. Missing identity is never promoted to owner. */
function read(raw) {
  object(raw, 'hook input');
  const event = nonempty(raw.hook_event_name, 'hook_event_name');
  if (!EVENTS.includes(event)) throw new Error(`Unsupported Codex hook event: ${event}`);
  nonempty(raw.session_id, 'session_id');
  nonempty(raw.cwd, 'cwd');
  if (TOOL_EVENTS.has(event)) {
    nonempty(raw.tool_name, 'tool_name');
    object(raw.tool_input, 'tool_input');
  }
  if (event === 'SubagentStart' || event === 'SubagentStop') nonempty(raw.agent_id, 'agent_id');
  return {
    client: 'codex',
    event,
    session: raw.session_id,
    turn: raw.turn_id ?? null,
    cwd: raw.cwd,
    model: raw.model ?? null,
    permissionMode: raw.permission_mode ?? null,
    transcript: raw.transcript_path ?? null,
    agent: { id: raw.agent_id ?? null, type: raw.agent_type ?? null, transcript: null },
    tool: {
      name: raw.tool_name ?? null,
      input: raw.tool_input ?? null,
      response: raw.tool_response ?? null,
      paths: raw.tool_name === 'apply_patch' ? PATCH.targets(raw.tool_input.command, raw.cwd) : [],
      interrupted: raw.is_interrupt === true,
    },
    lastMessage: raw.last_assistant_message ?? null,
    stopActive: raw.stop_hook_active === true,
    source: raw.source ?? null,
    reason: raw.reason ?? null,
    prompt: raw.prompt ?? null,
    trigger: raw.trigger ?? null,
    error: raw.error ?? null,
  };
}

/** Refuse a tool call (PreToolUse or PermissionRequest only). */
function deny(event, reason) {
  nonempty(reason, 'reason');
  if (event === 'PreToolUse')
    return { hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: reason } };
  if (event === 'PermissionRequest')
    return { hookSpecificOutput: { hookEventName: event, decision: { behavior: 'deny', message: reason } } };
  throw new Error(`A tool denial is not supported for ${event}`);
}

/** A hook cannot put the question to the owner: stop the action, and say where the owner takes it. */
function ask(event, reason) {
  if (!['PreToolUse', 'PermissionRequest'].includes(event)) throw new Error(`An approval request is not supported for ${event}`);
  return deny(event, `Owner decision required: ${nonempty(reason, 'reason')} Ask the owner in this chat and wait for the yes, or the owner runs the command from their own terminal or decides it on the board.`);
}

/** Add text to the model's context. */
function context(event, text) {
  if (!CONTEXT_EVENTS.has(event)) throw new Error(`Additional context is not implemented for ${event}`);
  nonempty(text, 'context');
  return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
}

/** Keep the agent going (Stop or SubagentStop only). */
function block(reason, event) {
  nonempty(reason, 'reason');
  if (!['Stop', 'SubagentStop'].includes(event)) throw new Error('block requires Stop or SubagentStop');
  return { decision: 'block', reason };
}

/** A permission decision by name. There is no allow: it throws on purpose. */
function decision(event, value, reason) {
  if (value === 'deny') return deny(event, reason);
  if (value === 'ask') return ask(event, reason);
  if (value === 'defer') return {};
  throw new Error('Automatic allow decisions are intentionally not implemented');
}

/**
 * Check the payload against the trusted run context, ask the policy, and build the answer. The policy gets the
 * normalized input and a frozen copy of the run context, and returns { kind: pass|deny|ask|context|block, ... }.
 * @param {object} raw the hook payload
 * @param {{ policy: Function, runContext: { client: string, session: string, agent?: string|null, role: string } }} opts
 */
async function evaluate(raw, { policy, runContext }) {
  const input = read(raw);
  if (typeof policy !== 'function') throw new TypeError('A policy callback is required');
  object(runContext, 'runContext');
  if (runContext.client !== 'codex' || runContext.session !== input.session)
    throw new Error('Hook session does not match run context');
  if ((runContext.agent ?? null) !== input.agent.id) throw new Error('Hook agent does not match run context');
  if (!ROLES.includes(runContext.role)) throw new Error('Unknown run role');
  const result = object(await policy(input, Object.freeze({ ...runContext })), 'policy result');
  switch (result.kind) {
    case 'pass':
      return {};
    case 'deny':
      return deny(input.event, result.reason);
    case 'ask':
      return ask(input.event, result.reason);
    case 'context':
      return context(input.event, result.text);
    case 'block':
      return block(result.reason, input.event);
    default:
      throw new Error(`Unknown policy decision: ${result.kind}`);
  }
}

/** A message shown to the user. */
const message = (text) => ({ systemMessage: nonempty(text, 'message') });
/** The context text of an answer, if it has one. */
const contextOf = (answer) => answer?.hookSpecificOutput?.additionalContext;

module.exports = { EVENTS, ROLES, read, deny, ask, context, contextOf, message, block, decision, evaluate };
