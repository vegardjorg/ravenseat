// =============================================================
// agentGuard.js: which agent types the queue's agent guards apply to (owner decision B3, 2026-11-12).
//
// Why: the push, network, queue CLI and write guards used to apply only to the agent types on a list (track, track-d,
// the reviewers and helpers, trackGuard.queueAgentTypes()). A general-purpose or Explore agent the orchestrator started,
// or the user's own subagent, got none of them (review 2026-11-11, S7). Now every non-empty agent_type is guarded, with
// an exception list for the types the owner names.
//
// The setting (queue.config.json, lib/settings/guards.js, category Command and secret guards):
//   agentGuard.enabled  false (default since Q-U2, owner 12.12): only the queue's own types are guarded; the user's
//                       own subagents (Explore, general-purpose, custom) work under the main session's rules. true:
//                       every subagent is guarded (B3, 2026-11-12, the default until 12.12).
//   agentGuard.except   [] (default): with enabled true, agent types that are not guarded, compared without case, with
//                       or without a plugin prefix ("general-purpose", "myplugin:helper"); one doctor INFO line each.
//
// The floor: the queue's own agent types (track, track-d, every shipped agent, the reviewers and helpers) are always
// guarded. Neither `enabled: false` nor `except` can take them out, so nothing is weaker than it was before B3.
//
// The main session: it has no agent_type and is never guarded. A main session started with `claude --agent <name>` has
// an agent_type but no agent_id (Claude Code sends agent_id only inside a subagent), so the hooks pass
// `subagent: Boolean(agent_id)` and such a session is not guarded unless its type is one of the queue's own. Callers
// that do not know (pure tests) leave `subagent` out, which counts as a subagent.
//
// Pure, no I/O. Tested in lib/__tests__/agentGuard.test.ts.
// =============================================================
'use strict';

/** The defaults (the same values as STANDARD.agentGuard in lib/queueConfig.js). */
const DEFAULTS = Object.freeze({ enabled: false, except: Object.freeze([]) });

/** Always guarded, whatever the config says. */
const TRACK_TYPES = Object.freeze(['track', 'track-d']);

/**
 * Q-U2: the shipped queue agents (plugin/agents), always guarded even when a caller passes no queueTypes: with
 * agentGuard.enabled off by default, the floor must not depend on the caller reading the config. reviewer-* by prefix.
 */
const SHIPPED_TYPES = Object.freeze(['ask', 'researcher', 'triage', 'reviewer']);
const shipped = (t) => SHIPPED_TYPES.includes(t) || t.startsWith('reviewer-');

/** The agent type without any plugin prefix ("ravenseat:reviewer" -> "reviewer"), lower case; '' for none. */
const bare = (agentType) => String(agentType ?? '').replace(/^.*:/, '').trim().toLowerCase();

/**
 * The policy from a config (config() or its agentGuard part): { enabled, except } with except as lower-case strings.
 * A missing `enabled` reads as the default (off, Q-U2); any other value but false (a malformed one) reads as on.
 * @param {object|null|undefined} k  config() or { agentGuard }
 */
function policyOf(k) {
  const own = k && typeof k === 'object' ? (k.agentGuard ?? k) : {};
  const g = own && typeof own === 'object' && !Array.isArray(own) ? own : {};
  const except = Array.isArray(g.except)
    ? g.except.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().toLowerCase())
    : [];
  return { enabled: g.enabled === undefined ? DEFAULTS.enabled : g.enabled !== false, except };
}

/** Is this agent type on the exception list (the full name or the bare one)? */
function isExcepted(agentType, except) {
  const full = String(agentType ?? '').trim().toLowerCase();
  const b = bare(agentType);
  return (except ?? []).some((x) => {
    const e = String(x).toLowerCase();
    return e === full || e === b;
  });
}

/**
 * Is this agent guarded?
 * @param {string|null|undefined} agentType  the hook payload's agent_type
 * @param {{ queueTypes?: Set<string>|string[], policy?: { enabled?: boolean, except?: string[] }, subagent?: boolean }} [o]
 *   queueTypes: the queue's own types beyond track/track-d (trackGuard.queueAgentTypes()), always guarded;
 *   policy: policyOf(config()), default DEFAULTS; subagent: false for a main session started with --agent.
 */
function isGuarded(agentType, { queueTypes, policy, subagent } = {}) {
  const t = bare(agentType);
  if (!t) return false;
  if (TRACK_TYPES.includes(t) || shipped(t)) return true;
  const own = new Set([...(queueTypes ?? [])].map((x) => bare(x)));
  if (own.has(t)) return true;
  const p = policyOf({ agentGuard: policy ?? DEFAULTS });
  if (!p.enabled) return false;
  if (subagent === false) return false;
  return !isExcepted(agentType, p.except);
}

/**
 * agentGuard.queueRules (off switch, owner request 02.12.2026): do the queue agent rules of the push guard apply (never
 * push, no git aliases or non-builtin subcommands, only the allowed queue commands, no migration run, no unread or
 * push-shaped line, no gate evidence touched)? true unless it is exactly false; malformed reads as on, never weaker.
 * Friction: each rule denies a call the agent then rewrites or reports; off lifts them for every guarded agent, which
 * then gets the main session's push rules. The network guard (guards.agentNetwork), the control file write guard and
 * the denial of config writers, override flags and --by owner stay (lib/pushGuard.js agentQueueReason relaxed).
 * @param {object} k config()
 */
function queueRulesOn(k) {
  const g = k && typeof k === 'object' ? k.agentGuard : null;
  return !(g && typeof g === 'object' && g.queueRules === false);
}

/**
 * The doctor lines for the setting (lib/settingsView.js doctorRows): with it on, an INFO per exception.
 * @param {object} k config()
 * @returns {{ status: 'INFO', message: string, fix: null }[]}
 */
function doctorLines(k) {
  const p = policyOf(k);
  const out = [];
  // Q-U2 (owner 12.12): off is the default, so it gives no WARN; the exception list matters only when it is on.
  if (p.enabled)
    for (const e of p.except)
      out.push({
        status: 'INFO',
        message: `agentGuard.except: ${e} has no push, network or write guard (the queue's own agent types stay guarded)`,
        fix: null,
      });
  return out;
}

module.exports = { DEFAULTS, TRACK_TYPES, bare, policyOf, isExcepted, isGuarded, queueRulesOn, doctorLines };
