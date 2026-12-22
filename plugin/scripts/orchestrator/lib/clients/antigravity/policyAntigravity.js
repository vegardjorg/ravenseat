// =============================================================
// clients/antigravity/policyAntigravity.js: the policy host ./bridge.cjs loads (`--policy`, named by packageBuild.js cli):
// { resolveContext, decide } for one Antigravity hook call, answered by the rules Claude's hooks use.
//
// No rule lives here. ./policy.js createPolicy gets its callbacks from the guards themselves, loaded as libraries:
//   assessWrite      hook-write-guard.mjs decideWrite (lib/writeGuard.js, lib/controlFiles.js, away mode); the main
//                    session's control file ask is built from the same lib/approvalAsk.js calls (mainControlAsk)
//   assessShell      hook-push-guard.mjs decideShell, once per folder the call may run in
//   assessOtherTool  pass: Claude's guards have no rule for these tools either
// Which session is it (runOf)? The conversation id in the time log (HN-8b), else in the output of a launched run, else
// a launched run's own worktree (the id is printed a moment after the first hook may fire). A known run is a queue agent
// with its role. An id the queue does not know is the user's own session: the answers Claude's main session gets.
// Outside a queue project every call passes, as Claude's hooks do nothing there. The project is found from the payload's
// cwd and workspacePaths, never from process.cwd(): Antigravity starts a hook in the folder that holds hooks.json.
// An ask goes through lib/noDialog.js like every hook's (a deny with one line unless approvals.dialog is on).
// Not carried over: the prompt shape and owner-first checks (Claude Code's own dialogs and chat), the soft write warnings
// (PreToolUse takes no context here), and the owner's chat word (the transcript is Antigravity's format, so none is read).
// An error is thrown on purpose: the bridge turns it into a deny. Time: the push guard's git calls block the bridge's own
// timers, and Antigravity lets a hook that is too slow through, so the budget here is below the bridge's 8 s.
// Loading this file has no side effect (setup loads it to check it, packageBuild.js policyHostReady).
// Tested in antigravityHooks.test.ts, and as the real child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createPolicy, shellDirs } = require('./policy.js');
const { ALLOWED_ROLES } = require('./hooks.js');
const PR = require('../../projectRoot.js');

const CLIENT = 'antigravity';
const SCRIPTS = path.resolve(__dirname, '..', '..', '..');
/** Milliseconds from the start of the process: the push guard's git calls end by then, and a later pass is a deny. */
const BUDGET_MS = 6000;
const PASS = Object.freeze({ kind: 'pass' });

let guardsLoading = null;
/** Claude's two guards as libraries (as lib/userHookPowers.js decideWithGuard loads one), with this hook's time budget. */
function loadGuards() {
  guardsLoading ??= (async () => {
    globalThis.RAVENSEAT_HOOK_LIBRARY = true;
    const before = process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
    process.env.QUEUE_PUSH_GUARD_BUDGET_MS = String(BUDGET_MS); // the push guard reads it once, while it loads
    try {
      const { decideWrite } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-write-guard.mjs')).href);
      const { decideShell } = await import(pathToFileURL(path.join(SCRIPTS, 'hook-push-guard.mjs')).href);
      return { decideWrite, decideShell };
    } finally {
      if (before === undefined) delete process.env.QUEUE_PUSH_GUARD_BUDGET_MS;
      else process.env.QUEUE_PUSH_GUARD_BUDGET_MS = before;
    }
  })();
  return guardsLoading;
}

/** What the host reads from the project (the tests pass their own). A file that is there but unreadable throws. */
const projectReads = {
  config: () => require('../../queueConfig.js').config(),
  configFile: (root) => require('../../queueConfig.js').configFile(root),
  dataFolder: () => require('../../queueConfig.js').dataFolder(),
  queue: () => {
    const folder = projectReads.dataFolder();
    const queue = require('../../hookQueueRead.js').queueOf(folder);
    // Null is both "no queue yet" and "broken"; a broken one could hide a running queue agent.
    if (!queue && fs.existsSync(path.join(folder, require('../../store/families.js').family('queue').file))) {
      throw new Error('The queue file cannot be read');
    }
    return queue;
  },
  logText: () => {
    try {
      return require('../../timeLogArchive.js').readText(require('../../queueConfig.js').timeLog());
    } catch (e) {
      if (e?.code === 'ENOENT') return ''; // no row was ever written
      throw e;
    }
  },
};

/** The first of the call's folders that lies in a queue project (lib/projectRoot.js queueActive), or null. */
function projectDir(dirs, env) {
  const inProject = (dir) => {
    const tree = PR.gitTree(dir);
    return tree !== null && PR.queueActive({ env, main: tree.main });
  };
  return dirs.find(inProject) ?? null;
}

const foldersOf = ({ cwd, workspacePaths }) =>
  [cwd, ...(Array.isArray(workspacePaths) ? workspacePaths : [])].filter((d) => typeof d === 'string' && path.isAbsolute(d));

/** True when a folder is the worktree the queue gives this task (`.claude/worktrees/queue-<id>`, or with a `-<n>`). */
function inTaskWorktree(dirs, taskId) {
  return dirs.some((dir) => {
    const tree = PR.gitTree(dir);
    if (!tree || tree.top === tree.main) return false;
    const own = require('../../trackLauncher.js').worktreePathFor(tree.main, taskId);
    return PR.samePath(tree.top, own) || (tree.top.startsWith(`${own}-`) && /^\d+$/.test(tree.top.slice(own.length + 1)));
  });
}

/** The agent type of the queue run this conversation is, or null when the queue does not know it. */
function runOf(conversationId, dirs, reads) {
  const isRun = (r) => r?.client === CLIENT && r.agent_id === conversationId;
  const lines = reads.logText().split('\n').filter((l) => l.includes(conversationId));
  const row = require('../../timeCost.js').readRows(lines.join('\n')).findLast(isRun);
  if (row) return row.agent_type || 'track';
  const tasks = reads.queue()?.tasks ?? [];
  const launched = require('../../trackActivity.js').launchedRows(tasks, []).find(isRun);
  if (launched) return launched.agent_type || 'track';
  const AT = require('../../logic/attempt.js');
  for (const task of tasks) {
    const x = AT.current(task);
    if (x?.launched && x.client === CLIENT && x.state !== 'ended' && inTaskWorktree(dirs, task.id)) return x.launched.role || 'track';
  }
  return null;
}

/** The run role for an agent type: a type ./hooks.js does not know is a helper, never the orchestrator. */
function roleOf(agentType) {
  const bare = PR.bareAgentType(agentType);
  return ALLOWED_ROLES.has(bare) && bare !== 'orchestrator' ? bare : 'helper';
}

/**
 * The hook call in the guards' names (lib/clients/claude/hookInput.js read). A queue agent has an agent id and type; the
 * user's own session has neither, which is how the guards know the main session.
 */
function payloadOf(input, context, tool, cwd = input.cwd) {
  const agent = context.agentType ? { id: input.conversationId, type: context.agentType } : { id: null, type: null };
  return { ...input, cwd, permissionMode: null, transcript: null, agent: { ...agent, transcript: null }, tool };
}

/** A guard's answer ({ decision, reason, rule }) as a policy answer; the rule and guard go on the guard log row. */
function answerOf(r, guard) {
  if (r?.decision === 'deny') return { kind: 'deny', reason: r.reason, rule: r.rule, guard };
  if (r?.decision === 'ask') return { kind: 'force_ask', reason: r.reason, rule: r.rule, guard };
  return PASS;
}

/** The main session's write of a control file, as hook-write-guard.mjs mainSessionAsk decides it (that one also answers). */
function mainControlAsk(p, reads) {
  const AA = require('../../approvalAsk.js');
  const cfg = reads.config();
  if (!AA.setupOf(cfg).ask) return null;
  const filePath = p.tool.input.file_path;
  const finding = AA.controlWriteFinding({ filePath, mainTree: cfg.root, scriptsDir: SCRIPTS, configFile: reads.configFile(cfg.root) });
  if (!finding) return null;
  const command = `${p.tool.name} ${filePath} (proposed write)`;
  const away = require('../../awayMode.js').hookAway({ cfg, folder: reads.dataFolder(), finding, command, tool: 'Write', cwd: p.cwd });
  const { decision, reason, rule } = AA.forMode(finding, p.permissionMode, { away });
  return { decision, reason: `Write guard: ${reason}`, rule };
}

/**
 * The host. Every option is for the tests; the bridge uses the defaults.
 * @param {{ reads?: object, guards?: () => Promise<object>, shellContext?: object, env?: object, enter?: (dir: string) => void,
 *   elapsed?: () => number, record?: (row: object) => void }} [o]
 *   enter: makes the project the process's own, so the config and the guards read that one; elapsed: ms since the start
 */
function createHost({
  reads = projectReads,
  guards = loadGuards,
  shellContext = {},
  env = process.env,
  enter = (dir) => process.chdir(dir),
  elapsed = () => performance.now(),
  record = (row) => require('../../guardLog.js').recordHook(row),
} = {}) {
  const policy = createPolicy({
    lookupRun: ({ conversationId, cwd, workspacePaths }) => {
      const base = { client: CLIENT, session: conversationId };
      const dirs = foldersOf({ cwd, workspacePaths });
      const project = projectDir(dirs, env);
      if (!project) return { ...base, role: 'orchestrator', agentType: null, inQueue: false };
      enter(project);
      const agentType = runOf(conversationId, dirs, reads);
      return { ...base, role: agentType ? roleOf(agentType) : 'orchestrator', agentType, inQueue: true };
    },

    assessWrite: async ({ input, context, filePath }) => {
      const { decideWrite } = await guards();
      let asked = null;
      const { config, configFile, dataFolder } = reads;
      const p = payloadOf(input, context, { name: input.tool.name === 'edit_file' ? 'Edit' : 'Write', input: { file_path: filePath } });
      const r = decideWrite(p, { config, configFile, dataFolder, mainAsk: (i) => (asked = mainControlAsk(i, reads)) !== null });
      return answerOf(asked ?? r, 'write');
    },

    assessShell: async (input, context) => {
      const { decideShell } = await guards();
      const command = input.tool.name === 'run_command' ? input.tool.input.CommandLine : input.tool.input.Input;
      let worst = PASS;
      for (const cwd of new Set(shellDirs(input))) {
        const answer = answerOf(decideShell(payloadOf(input, context, { name: 'Bash', input: { command } }, cwd), shellContext), 'push');
        if (answer.kind === 'deny') return answer;
        if (elapsed() >= BUDGET_MS) {
          return { kind: 'deny', rule: 'time-budget', guard: 'push', reason: 'push-guard: the checks of this command ran out of time, so it was not run. Run it again; if it keeps happening, git is slow in this checkout.' };
        }
        if (answer.kind !== 'pass') worst = answer;
      }
      return worst;
    },

    assessOtherTool: () => PASS,
  });

  return {
    // Only a tool call is decided here. The other events skip the lookup, so an unreadable queue or log never ends the
    // conversation (the bridge's block on PreInvocation) and costs no time there.
    resolveContext: async (raw) =>
      raw?.hookEventName === 'PreToolUse'
        ? policy.resolveContext(raw)
        : { client: CLIENT, session: raw?.conversationId, role: 'orchestrator', agentType: null, inQueue: false },
    async decide(input, context) {
      if (!context.inQueue) return PASS;
      const answer = await policy.decide(input, context);
      if (answer.kind === 'pass') return answer;
      const asks = answer.kind !== 'deny';
      // policy.js's own answers carry no rule: its ask is always about an agent control file.
      const rule = answer.rule ?? (asks ? 'control-file' : 'role');
      const { decision, reason } = require('../../noDialog.js').held(asks ? 'ask' : 'deny', answer.reason, { cfg: reads.config, rule });
      record({ guard: answer.guard ?? CLIENT, rule, decision, input: payloadOf(input, context, input.tool) });
      return { kind: decision === 'deny' ? 'deny' : 'force_ask', reason };
    },
  };
}

module.exports = { ...createHost(), createHost, BUDGET_MS };
