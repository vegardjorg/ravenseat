// =============================================================
// clients/antigravity/policyAntigravity.js: the policy host ./bridge.cjs loads (`--policy`, named by packageBuild.js cli):
// { resolveContext, decide } for one Antigravity hook call, answered by the rules Claude's hooks use.
//
// No rule lives here. ./policy.js createPolicy gets its callbacks from the guards themselves, loaded as libraries:
//   assessWrite      hook-write-guard.mjs decideWrite (lib/writeGuard.js, lib/controlFiles.js, away mode); the main
//                    session's control file ask is built from the same lib/approvalAsk.js calls (mainControlAsk)
//   assessShell      hook-push-guard.mjs decideShell, once per folder the call may run in; the board key check also
//                    reads the line as PowerShell does (backslash paths), since agy's shell on Windows is not known
//   assessRead       the stored board key, closed to queue agents as in hook-read-guard.mjs (lib/secretReads.js
//                    isBoardKey). The rest of that guard (privatePaths, guards.secretReads) is not asked here yet
//   assessOtherTool  pass: Claude's guards have no rule for these tools either
// Which session is it (runOf)? The queue's launch record comes first (the run's id in its output file, else the task's
// worktree), then a row in the time log (HN-8b), which a run could write itself. Any other conversation in a folder under
// .claude/worktrees is a helper (owner decision 22.12), launched or not, never the main session; so is one in a worktree
// elsewhere on a queue branch or detached (isHelperTree). What is left is the user's own session: the answers Claude's main
// session gets. The guards see a helper as a track, the type they always guard.
// Outside a queue project every call passes, as Claude's hooks do nothing there. The project is found from the payload's
// cwd and workspacePaths, never from process.cwd(): Antigravity starts a hook in the folder that holds hooks.json. Under
// .claude/worktrees it is the folder above, read from the path and never from the worktree's .git, which a run can rewrite.
// An ask goes through lib/noDialog.js like every hook's (a deny with one line unless approvals.dialog is on).
// Not carried over: the prompt shape and owner-first checks (Claude Code's own dialogs and chat), the soft write warnings
// (PreToolUse takes no context here), and the owner's chat word (the transcript is Antigravity's format, so none is read).
// An error is thrown on purpose: the bridge turns it into a deny. Time: the push guard's git calls block the bridge's own
// timers, and Antigravity lets a hook that is too slow through, so the budget here is below the bridge's 8 s, and a
// write or a shell line that is not decided by then is a deny.
// Loading this file has no side effect (setup loads it to check it, packageBuild.js policyHostReady).
// Tested in antigravityHooks.test.ts, and as the real child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { createPolicy, shellDirs } = require('./policy.js');
const { ALLOWED_ROLES } = require('./hooks.js');
const { WRITE_TOOLS } = require('./toolPaths.js');
const PR = require('../../projectRoot.js');
const PK = require('../../pathKey.js');
const SR = require('../../secretReads.js');

const CLIENT = 'antigravity';
const SCRIPTS = path.resolve(__dirname, '..', '..', '..');
/** Milliseconds from the start of the process: the push guard's git calls end by then, and a later answer is a deny. */
const BUDGET_MS = 6000;
const PASS = Object.freeze({ kind: 'pass' });
const LATE = Object.freeze({
  kind: 'deny',
  rule: 'time-budget',
  reason: 'Ravenseat: the checks of this call ran out of time, so it was not run. Run it again; if it keeps happening, the machine is busy or git is slow in this checkout.',
});
/** The answer hook-read-guard.mjs and hook-push-guard.mjs give an agent that reads the stored board key. */
const boardKeyDeny = (by) => ({ kind: 'deny', reason: `${by}-guard: ${SR.boardKeyReason()}`, rule: 'key-file-read', guard: 'secrets' });

/** Every text in a tool argument, the names in an object too. */
function textsIn(value) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, v]) => [...(Array.isArray(value) ? [] : [name]), ...textsIn(v)]);
}

/** A text as the paths it can name: itself, and for a file:// URL the path in it, decoded and as written. */
function pathForms(text) {
  if (!/^file:/i.test(text)) return [text];
  const forms = [text, text.replace(/^file:(?:\/\/(?:localhost(?=\/))?(?:\/(?=[a-z]:))?)?/i, '')];
  try {
    forms.push(fileURLToPath(text));
  } catch {
    // error-ignored: no URL of a local file; the text as written is still tried
  }
  return forms;
}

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
  // Not timeLogArchive.js readText: that one skips a current file it cannot read once an archive exists. The current file
  // first, so a rotation in between shows its rows twice, never not at all.
  logText: () => {
    const textOf = (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (e) {
        if (e?.code === 'ENOENT') return ''; // no row was ever written, or it was rotated just now
        throw e;
      }
    };
    const log = require('../../queueConfig.js').timeLog();
    const current = textOf(log);
    return [...require('../../timeLogArchive.js').archives(log).map((a) => textOf(a.file)), current].join('\n');
  },
};

/**
 * The linked worktrees a folder lies in, outermost first, as { top, above }: every `.claude/worktrees/<name>` in its path
 * (as written and with links resolved), `above` the folder that holds `.claude`. The path alone answers there, since a
 * run can rewrite the `.git` and the branch in its worktree. Only a folder outside `.claude/worktrees` is looked up in
 * git (above: null).
 */
function worktreesAt(dir) {
  const found = [];
  for (const form of [PK.abs(dir), PK.key(dir)]) {
    for (const m of form.matchAll(/\/\.claude\/worktrees\/[^/]+/gi)) {
      found.push({ top: form.slice(0, m.index + m[0].length), above: path.resolve(form.slice(0, m.index + 1)) });
    }
  }
  if (found.length) return found;
  const tree = PR.gitTree(dir);
  return tree && tree.top !== tree.main ? [{ top: PK.abs(tree.top), above: null }] : [];
}

/**
 * The folder the queue project (lib/projectRoot.js queueActive) is found from, or null: first the one above a
 * `.claude/worktrees` any of the call's folders lies in, then the folders themselves. So a repository the run made, in its
 * worktree or elsewhere, never stands in for the project, whatever config it holds.
 */
function projectDir(dirs, env) {
  const inProject = (dir) => {
    const tree = PR.gitTree(dir);
    return tree !== null && PR.queueActive({ env, main: tree.main });
  };
  const above = dirs.flatMap(worktreesAt).flatMap((t) => t.above ?? []);
  return [...above, ...dirs].find(inProject) ?? null;
}

const foldersOf = ({ cwd, workspacePaths }) =>
  [cwd, ...(Array.isArray(workspacePaths) ? workspacePaths : [])].filter((d) => typeof d === 'string' && path.isAbsolute(d));

/**
 * The worktrees among the call's folders, as { folder, branch } in lower case (Windows and macOS take any case): the
 * name of a folder under `.claude/worktrees` (null for a worktree elsewhere) and the checked-out branch, 'head' when
 * detached or when lib/gitHead.js is not sure.
 */
function treesOf(dirs, env) {
  const tops = new Map(dirs.flatMap(worktreesAt).map((t) => [t.top, t.above]));
  return [...tops].map(([top, above]) => ({
    folder: above === null ? null : path.posix.basename(top).toLowerCase(),
    branch: require('../../gitHead.js').headBranch(top, env)?.toLowerCase() ?? 'head',
  }));
}

/**
 * Is a run in this worktree a helper, whatever else is known? Under `.claude/worktrees` always (owner decision 22.12).
 * Elsewhere on a `<branchPrefix><id>` branch or detached, as in lib/autonomy.js trackWorktreeVerdict: there only a
 * worktree known to be on another branch is the user's own.
 */
const isHelperTree = (t, prefix) => t.folder !== null || t.branch === 'head' || t.branch.startsWith(prefix);

/**
 * The task whose worktree one of these is: by the folder's name (lib/trackLauncher.js worktreePathFor), else by its
 * branch, which the run can switch, else by that name with a `-<n>`.
 */
function taskIn(trees, tasks, prefix) {
  const matches = [
    (t, task) => t.folder === `queue-${task.id}`.toLowerCase(),
    (t, task) => t.branch === String(task.branch ?? `${prefix}${task.id}`).toLowerCase(),
    (t, task) => t.folder?.replace(/-\d+$/, '') === `queue-${task.id}`.toLowerCase(),
  ];
  for (const match of matches) {
    const task = tasks.find((x) => trees.some((t) => match(t, x)));
    if (task) return task;
  }
  return null;
}

/** The agent type of the queue run this conversation is, or null for the user's own session (see the header). */
function runOf(conversationId, dirs, reads, env) {
  const isRun = (r) => r?.client === CLIENT && r.agent_id === conversationId;
  const { current } = require('../../logic/attempt.js');
  const launched = (reads.queue()?.tasks ?? []).filter((task) => {
    const x = current(task);
    return x?.launched && x.client === CLIENT && x.state !== 'ended';
  });
  // launchedRows skips an output file it cannot read. One that is there could be this conversation's, so it is kept.
  let unread = null;
  const noted = (read) => (file) => {
    try {
      return read(file);
    } catch (e) {
      if (e?.code !== 'ENOENT') unread = e;
      throw e;
    }
  };
  const files = { readText: noted((f) => fs.readFileSync(f, 'utf8')), statOf: noted((f) => fs.statSync(f)) };
  const prefix = String(reads.config().branchPrefix || 'queue/').toLowerCase();
  const trees = treesOf(dirs, env);
  const here = taskIn(trees, launched, prefix); // its output file first: most often the only one that has to be read
  const byId = [...new Set(here ? [here, ...launched] : launched)].find((task) => require('../../trackActivity.js').launchedRows([task], [], files).some(isRun));
  const run = byId ?? here;
  if (run) return current(run).launched.role || 'track';

  const lines = reads.logText().split('\n').filter((l) => l.includes(conversationId));
  const row = require('../../timeCost.js').readRows(lines.join('\n')).findLast(isRun);
  if (row) return row.agent_type || 'track';
  if (trees.some((t) => isHelperTree(t, prefix))) return 'helper';
  if (unread) throw unread;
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

/** A guard's answer ({ decision, reason, rule, guard }) as a policy answer; rule and guard go on the guard log row. */
function answerOf(r, guard) {
  const kind = { deny: 'deny', ask: 'force_ask' }[r?.decision];
  return kind ? { kind, reason: r.reason, rule: r.rule, guard: r.guard ?? guard } : PASS;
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
      const type = runOf(conversationId, dirs, reads, env);
      const role = type ? roleOf(type) : 'orchestrator';
      // By default the guards leave a type they do not know unguarded (lib/agentGuard.js), so a helper is a track there.
      return { ...base, role, agentType: role === 'helper' ? 'track' : type, inQueue: true };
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
        if (context.agentType && SR.shellReadsBoardKey(command, { folder: reads.dataFolder(), cwd, shell: 'powershell' })) return boardKeyDeny('push');
        if (answer.kind !== 'pass') worst = answer;
        if (elapsed() >= BUDGET_MS) break; // decide() makes it a deny
      }
      return worst;
    },

    // A call can name its file in an argument ./toolPaths.js does not know, so every text in the arguments is tried too.
    assessRead: ({ input, context, filePath }) => {
      if (!context.agentType) return PASS;
      const texts = [filePath, ...textsIn(Object.values(input.tool.input))].filter(Boolean);
      const named = new Set(texts.flatMap(pathForms).map((p) => path.resolve(input.cwd, p)));
      let tried = 0;
      for (const p of named) {
        if (tried++ && elapsed() >= BUDGET_MS) return LATE; // a list made long enough would else end in the bridge's kill
        if (SR.isBoardKey(p, reads.dataFolder())) return boardKeyDeny('read');
      }
      return PASS;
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
      let answer = await policy.decide(input, context);
      const { name, input: args } = input.tool;
      const acts = WRITE_TOOLS.has(name) || name === 'run_command' || (name === 'manage_task' && args.Action === 'send_input');
      if (acts && answer.kind !== 'deny' && elapsed() >= BUDGET_MS) answer = LATE;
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
