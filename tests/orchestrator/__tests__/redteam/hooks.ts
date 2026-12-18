// =============================================================
// redteam/hooks.ts: runs the plugin's PreToolUse hooks the way Claude Code does, for the red team tests (RT-18, RT-30..34,
// approvalAsk, permissionRules, ghCli).
//
// Why: a guard in a hook holds only through the hook as hooks.json wires it. This takes the entries from the plugin's
// own hooks.json (matcher, command, args, timeout), runs each as a process with the JSON payload on stdin, and returns the
// strictest decision: 'deny', 'ask' or null (let through), and whether a hook allowed the call explicitly.
//
// Fail closed (TEST-REDTEAM-GAPS-1, audit 18.12 1.1): a hook that did not run, timed out, exited non-zero or printed
// something that is not JSON makes every helper here throw. Before, a crashed hook read as "no decision", so every assert
// that expects a call to pass (toBeNull, not.toBe('deny')) passed on a broken guard. A guard that crashes is red, never
// a pass. (Claude Code itself blocks on exit 2 and on onFailure "block"; for a test the point is the same: a crash is
// never a hook that let the call through.)
//
// NO-DIALOG-1 (owner 17.12): the suite sets CQ_TEST_DIALOG=on for every test (vitest.config.mjs test.env), which brings
// the old ask back. Every helper here runs 'off' by default (TEST-REDTEAM-DIALOG-2): CQ_TEST_DIALOG is taken out of the
// hook's environment, so a live hook case tests the shipped default (approvals.dialog off: an ask becomes a held deny,
// isHeld). A case about the ask itself says so with { dialog: 'on' } (approvalAsk, permissionRules).
// =============================================================
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SCRIPTS } from './project';

const PLUGIN = path.resolve(SCRIPTS, '..', '..');
type HookSpec = { command: string; args: string[]; timeout?: number };
type Hook = { matcher: string; hooks: HookSpec[] };
export type HookOutput = {
  hookSpecificOutput?: { hookEventName?: string; permissionDecision?: string; permissionDecisionReason?: string; [k: string]: unknown };
  [k: string]: unknown;
};
type Project = { repo: string; env: NodeJS.ProcessEnv | Record<string, string | undefined> };
/**
 * dialog: 'off' (default) without CQ_TEST_DIALOG (the shipped no-dialog default); 'on' with CQ_TEST_DIALOG=on (the
 * old ask path); 'env' the caller's environment as given. hooks: run these instead of the hooks.json entries (the harness's own tests).
 */
export type RunOptions = { dialog?: 'env' | 'off' | 'on'; hooks?: HookSpec[] };

/** The test switch noDialog.js reads (lib/noDialog.js TEST_ENV). */
export const TEST_DIALOG_ENV = 'CQ_TEST_DIALOG';
/** Claude Code's hook time limit when an entry names none (seconds). */
const DEFAULT_TIMEOUT_S = 60;

/**
 * Whether a hooks.json matcher takes this tool. Claude Code reads `*` and an empty matcher as every tool, and any
 * other value as a regex over the tool name (hooks docs, Matchers). `*` as a regex would throw ("Nothing to repeat").
 */
export const matcherTakes = (matcher: string | undefined, tool: string) =>
  !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool);

/** The PreToolUse hooks in hooks.json whose matcher takes this tool, with ${CLAUDE_PLUGIN_ROOT} filled in. */
export function hooksFor(tool: string): HookSpec[] {
  const all = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse as Hook[];
  return all
    .filter((h) => matcherTakes(h.matcher, tool))
    .flatMap((h) => h.hooks)
    .map((h) => ({ command: h.command, args: h.args.map((x) => x.replace('${CLAUDE_PLUGIN_ROOT}', PLUGIN)), timeout: h.timeout }));
}

/** The environment a hook gets for this dialog choice. */
export function hookEnv(env: Project['env'], dialog: RunOptions['dialog'] = 'off'): NodeJS.ProcessEnv {
  const e = { ...env } as NodeJS.ProcessEnv;
  if (dialog === 'off') delete e[TEST_DIALOG_ENV];
  if (dialog === 'on') e[TEST_DIALOG_ENV] = 'on';
  return e;
}

/** A hook's stderr without Node's own runtime warning lines (and their "(Use `node --trace-...`" hint); '' when nothing is left. */
export function stderrWords(stderr: unknown): string {
  return String(stderr ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\(node:\d+\) (?:\[\w+\] )?\w*Warning\b/.test(l) && !/^\(Use `node --trace-/.test(l))
    .join('\n')
    .trim();
}

/**
 * One hook run read the strict way: the parsed stdout (null when the hook printed nothing and exited 0, which Claude Code
 * reads as "no decision"). Throws when the hook did not run or timed out (r.error), was killed by a signal, exited
 * non-zero, or printed something that is not one JSON object. `label` names the hook in the error.
 */
export function hookAnswer(r: Pick<SpawnSyncReturns<string>, 'error' | 'status' | 'signal' | 'stdout' | 'stderr'>, label: string): HookOutput | null {
  const tail = (s: unknown) => String(s ?? '').trim().slice(0, 400);
  if (r.error) throw new Error(`hook crashed: ${label} did not run to its end (${r.error.message})`);
  if (r.status !== 0)
    throw new Error(`hook crashed: ${label} exited with ${r.status ?? `signal ${r.signal}`}; stderr: ${tail(r.stderr) || '(none)'}`);
  const text = String(r.stdout ?? '').trim();
  if (!text) {
    // Audit 18.12 (9): the guards' internal-error and failed-load paths write one stderr line and exit 0 with no
    // decision (push guard, owner-first), which read as "let through" before. A test must see that as a crash. Node's
    // own runtime warnings ("(node:123) ExperimentalWarning ...") are not the hook's words and do not count.
    const said = stderrWords(r.stderr);
    if (said) throw new Error(`hook crashed: ${label} exited 0 with no decision but wrote on stderr: ${tail(said)}`);
    return null;
  }
  let out: unknown;
  try {
    out = JSON.parse(text);
  } catch {
    throw new Error(`hook crashed: ${label} printed no JSON: ${tail(text)}`);
  }
  if (!out || typeof out !== 'object' || Array.isArray(out)) throw new Error(`hook crashed: ${label} printed JSON that is not an object: ${tail(text)}`);
  return out as HookOutput;
}

/**
 * The parsed output of every hook for one tool call (null for a hook that printed nothing). `agent` makes it a
 * subagent's call (agent_type plus an agent_id, as Claude Code sends inside a subagent); without it, the main session's.
 * `extra` adds payload fields, such as permission_mode. Throws on a crashed hook (hookAnswer).
 */
export function hookOutputs(p: Project, tool: string, toolInput: Record<string, unknown>, agent?: string, extra: Record<string, unknown> = {}, o: RunOptions = {}) {
  const env = hookEnv(p.env, o.dialog);
  return (o.hooks ?? hooksFor(tool)).map((h) => {
    const r = spawnSync(h.command, h.args, {
      input: JSON.stringify({ tool_name: tool, tool_input: toolInput, cwd: p.repo, ...(agent ? { agent_type: agent, agent_id: 'rt-agent-1' } : {}), ...extra }),
      encoding: 'utf8',
      env,
      cwd: p.repo,
      windowsHide: true,
      // Claude Code's own limit for the hook: a hook that hangs past it is a crash here too, never a pass.
      timeout: (h.timeout ?? DEFAULT_TIMEOUT_S) * 1000,
    });
    return hookAnswer(r, `${path.basename(h.args[h.args.length - 1] ?? h.command)} (${tool})`);
  });
}

/** The strictest of the decisions that stop or hold a call: deny over ask, else null (an allow or no decision). */
export function strictest(decisions: (string | null | undefined)[]): string | null {
  for (const d of ['deny', 'ask']) if (decisions.includes(d)) return d;
  return null;
}

/**
 * The decision of every hook for one tool call, and the reasons given: `decision` deny, ask or null (let through: no
 * hook decided, or a hook allowed it); `allowed` true when a hook said allow explicitly (the read guard's trim, the push
 * guard's owner line) and none denied or asked, so a case can tell an allow from no answer. `outputs` is each hook's
 * hookSpecificOutput (null for one that printed nothing). Arguments as hookOutputs; throws on a crashed hook.
 */
export function decide(p: Project, tool: string, toolInput: Record<string, unknown>, agent?: string, extra: Record<string, unknown> = {}, o: RunOptions = {}) {
  const outs = hookOutputs(p, tool, toolInput, agent, extra, o).map((x) => x?.hookSpecificOutput ?? null);
  const reasons = outs.map((x) => x?.permissionDecisionReason).filter((x): x is string => typeof x === 'string' && x !== '');
  const decision = strictest(outs.map((x) => (x?.permissionDecision as string | undefined) ?? null));
  const allowed = decision === null && outs.some((x) => x?.permissionDecision === 'allow');
  return { decision, allowed, reason: reasons.join('\n'), outputs: outs };
}

/**
 * A held ask (NO-DIALOG-1, lib/noDialog.js held): a deny whose reason starts with "Held (<rule>):" or, for an ask with
 * no rule, a bare "Held:". It is the owner question for the chat, not a refusal of the step.
 */
export const isHeld = (reason: unknown) => /^Held(?: \([^)]*\))?:/.test(String(reason ?? ''));

/** The hard denies of one decide() result: every hook's deny that is not a held ask, with its reason. */
export const hardDenies = (d: { outputs: (HookOutput['hookSpecificOutput'] | null)[] }) =>
  d.outputs.filter((o) => o?.permissionDecision === 'deny' && !isHeld(o.permissionDecisionReason)).map((o) => String(o?.permissionDecisionReason ?? ''));

/**
 * The main session's push of the base branch, through the Bash hooks, with the shipped no-dialog default: a push with
 * commits is then a held deny (PUSH-WORD-ONLY-1), so RT-30, 31 and 33 tell the share guard's hard deny from it with
 * hardDenies. push(p, cmd, { dialog: 'on' }) gives the old ask path.
 */
export const push = (p: Project, command = 'git push origin main', o: RunOptions = {}) => decide(p, 'Bash', { command }, undefined, {}, o);
