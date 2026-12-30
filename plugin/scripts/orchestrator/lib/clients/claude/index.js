// =============================================================
// clients/claude/index.js: the Claude Code adapter. Turns a mission descriptor (lib/logic/missionDescriptor.js) into
// what the orchestrator session starts a track with: the Agent tool call (subagent_type, model, message), the
// queue-fill.json entry, the fill, start and resume lines and the "same turn" block.
//
// The output is byte-identical to the Claude flow before the adapter split (locked by claudeDispatchCompat.test.ts).
// The Claude facts themselves (agent names, model list, message text) live in ./dispatch.js and the mission text
// pieces in ./mission.js, each with source and date. The transcript paths (folder, slug, agent files) live in
// ./transcript.js, exposed as transcripts, the hook and status line payloads in ./hookInput.js, exposed as hooks, and
// one transcript row as the event the core reads (usage, content blocks, handback, compaction, API error) in
// ./entries.js, exposed as entries (W2b1). The format canary (W4: unknown row types, a newer version, turns without
// usage, unknown API errors, no content) is ./canary.js, exposed as canary. HN-5: wakeLines (how `ravenseat wait` in
// the background wakes the session) and scheduleLines (the rescue pulse's /loop and CronCreate lines) are this host's
// text for cli/wait.mjs and cli/rescuePulse.mjs. HOST-WORK-1: builder is how lib/clientRunner.js starts Claude Code as a
// command for another orchestrator host (the arguments, and one output row as the event the runner reads). HOST-REV-1:
// helper is the same for a reviewer or the triage helper, read only (lib/reviewerStart.js).
//
// ROUTE-HELPERS-1: a failed run says `not-signed-in` or `quota` (FAILURES below), so that another client can take the work
// over. NOT MEASURED: no signed-out or used-up run was recorded. The texts and the name api_error_status were read in the
// installed program (claude.exe 2.1.358, 2026-12-27); that they come in the `result` row, after the init row, and that a
// refused sign-in has status 401 there, is assumed. A text that is not known stays a failed run without a reason, as before.
//
// Each part is loaded the first time it is used (W2c): the hooks that run on every tool call ask the registry for
// hooks, and must not pay for dispatch.js and lib/logic/base.js, which they never call (lib/__tests__/hookWeight.test.ts).
//
// Used by lib/clients/index.js (the registry). Tested in lib/__tests__/clientContract.test.ts and
// claudeDispatchCompat.test.ts.
// =============================================================
'use strict';

/** ./dispatch.js, loaded on first use. */
let dispatchFacts = null;
const D = () => (dispatchFacts ??= require('./dispatch.js'));

/**
 * What Claude Code gives the queue, as data (the core asks these, never the client name).
 *   sandbox           false: the queue's guards are hooks, not an OS sandbox around the agent
 *   resume            true: ravenseat resume starts a new agent on the same branch with a round prompt
 *   usage             true: the transcripts carry token usage (lib/timeCost.js)
 *   hooks             true: the plugin's hooks (push, write, read and end guards) run for every agent
 *   cloud             true: ravenseat cloud starts a track as a Claude Code cloud session
 *   structuredOutput  false: the answer is free text with a RESULT line, not a schema
 */
const capabilities = Object.freeze({
  sandbox: false,
  resume: true,
  usage: true,
  hooks: true,
  cloud: true,
  structuredOutput: false,
});

/**
 * The Agent tool call for a track: subagent_type (ravenseat:track in a plugin install, track in a vendored one), the model
 * (the descriptor's when it is one the Agent tool takes, otherwise config().models; null = the agent file's) and the
 * message that points at the prompt file.
 * @param {ReturnType<typeof import('../../logic/missionDescriptor.js').missionDescriptor>} d
 */
function dispatch(d) {
  const agent = D().agentForEffort(d.effort);
  const own = typeof d.model === 'string' && D().AGENT_MODELS.includes(d.model) ? d.model : null;
  return {
    subagent_type: require('../../projectRoot.js').agentRef(agent),
    model: own ?? D().modelFor(agent),
    ...(d.explicit_effort ? { effort: d.explicit_effort } : {}),
    prompt: d.prompt_file,
    message: D().trackMessage(d.track_id, d.prompt_file),
  };
}

/** The queue-fill.json entry: the neutral fields with the Claude ones in between, in the order skills have read. */
function fillEntry(d) {
  const r = require('../../logic/missionDescriptor.js').fillRecord(d);
  const x = dispatch(d);
  return {
    id: r.id,
    class: r.class,
    subagent_type: x.subagent_type,
    model: x.model,
    ...(d.model && d.model !== x.model ? { task_model: d.model } : {}),
    ...(d.explicit_effort ? { effort: d.explicit_effort } : {}),
    prompt: r.prompt,
    message: x.message,
    branch: r.branch,
    migr_block: r.migr_block,
    new: r.new,
    warning: r.warning,
  };
}

/** The agent part of fill's line per track: "subagent_type=ravenseat:track" plus model/effort when explicitly set. */
function agentLabel(d) {
  const x = dispatch(d);
  return `subagent_type=${x.subagent_type}${x.model ? `  model=${x.model}` : ''}${x.effort ? `  effort=${x.effort}` : ''}`;
}

/** The agent line `ravenseat start` prints (the thinking level comes from the agent file the effort picks). */
function startLine(d) {
  const x = dispatch(d);
  return `Agent: subagent_type ${x.subagent_type}${x.model ? ` · model=${x.model}` : ''}${x.effort ? ` · effort=${x.effort}` : ''} (thinkingLevel ${d.effort}).`;
}

/** The agent line `ravenseat resume` prints: the agent and the message for the round prompt. */
function resumeLine(d) {
  const x = dispatch(d);
  return `Agent: subagent_type ${x.subagent_type}${x.model ? ` · model=${x.model}` : ''}${x.effort ? ` · effort=${x.effort}` : ''}, message: ${x.message}`;
}

/**
 * HN-5: how this host runs `ravenseat wait` in the background and is woken when it exits (cli/wait.mjs). Claude Code
 * starts a new turn when a run_in_background command exits: the proven path, so cli/wait.mjs prints nothing extra here.
 * @param {{ command: string }} ctx command: the whole wait command (`ravenseat wait --pulse`)
 * @returns {string[]}
 */
function wakeLines({ command }) {
  return [
    `Wakeup: run ${command} with run_in_background (Bash or PowerShell); Claude Code starts a new turn when it exits. ` +
      'Only while this session is open (also via Remote Control).',
  ];
}

/**
 * HN-5: how this host runs the rescue pulse (cli/rescuePulse.mjs): Claude Code's /loop or CronCreate, ended with
 * CronDelete. `start` is what `rescue on` prints after its first line, `stop` the words for "stop it now".
 * @param {{ loop: string, cron: string, prompt: string }} l lib/rescuePulse.js loopLines
 * @returns {{ start: string[], stop: string }}
 */
function scheduleLines(l) {
  return {
    start: [
      "Start it in the orchestrator session with Claude Code's /loop:",
      `  ${l.loop}`,
      `Without /loop: CronCreate, cron "${l.cron}", recurring, with this prompt:`,
      `  ${l.prompt}`,
    ],
    stop: 'CronDelete the job (CronList shows its id), or end the /loop',
  };
}

/** The levels `claude --effort` takes (claude --help, 2.1.352, 2026-12-24). */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * SCRATCH-OUT-TEMP: the folders outside the worktree. Writable (--add-dir): the track's own work folder, and the folder of
 * its report when that is another one. Read only: the folder of its prompt, where the review packages and findings of a fix
 * round are too, and the root of the work folders (an earlier round's report), as Read rules ("//" is an absolute path; C:\x is //c/x), so no track can write another one's prompt.
 */
function folderArgs(p) {
  const path = require('node:path');
  const inside = (f, dir) => !path.relative(dir, f).startsWith('..') && !path.isAbsolute(path.relative(dir, f));
  const own = [p.work_folder, p.report_file && path.dirname(p.report_file)].filter(Boolean);
  const dirs = own.filter((f, i) => !own.slice(0, i).some((dir) => inside(f, dir)));
  const rule = (dir) => `Read(/${path.resolve(dir).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, c) => `/${c.toLowerCase()}`)}/**)`;
  const read = new Set([p.prompt_file && path.dirname(p.prompt_file), p.scratchpad].filter(Boolean).map(rule));
  return [...(read.size ? ['--allowedTools', ...read] : []), ...(dirs.length ? ['--add-dir', ...dirs] : [])];
}

/**
 * What the words of a failed run mean, in the order they are tried (the header says where they are from). The limit comes
 * first: its text can name /login as a way on. A plain 429 is not here: the API is busy, and that is not the plan's limit.
 */
const FAILURES = Object.freeze([
  ['quota', /\byou['\u2019]ve hit your (?:[\w'\u2019 -]{1,40} )?limit\b|\b(?:usage|spend) limit reached\b|\bcredit balance (?:is )?too low\b|\bout of (?:extra usage|usage credits)\b/i],
  ['not-signed-in', /\bnot (?:logged|signed) in\b|\brun \/login\b|\blogin expired\b|\bfailed to authenticate\b|\bauthentication failed\b|\binvalid api key\b|\boauth token (?:expired|revoked)\b/i],
]);

/** The reason of a failed `result` row as a word of lib/clientRunner.js FAILURES, or null. `said`: its own words. */
function failureOf(raw, said) {
  return FAILURES.find(([, re]) => re.test(said))?.[0] ?? (raw.api_error_status === 401 ? 'not-signed-in' : null);
}

/**
 * HOST-WORK-1: Claude Code started as a command, as a builder for an orchestrator that is not Claude Code
 * (lib/clientRunner.js). Flags from `claude --help`, 2.1.352, 2026-12-24.
 *
 * The plugin and its hooks stay on: no flag here drops settings, plugins or permission checks, and --agent makes the
 * session the track agent, which the push guard and the write guard always hold (lib/agentGuard.js). It is a main session,
 * not a subagent, so what needs an agent id or SubagentStop does not run for it: hook-track-end.mjs (no stop without a
 * report) and hook-track-context.mjs. The runner's verdict stands in for the first: no report, not done.
 * `settings` is what it loads from the folder it starts in, and `nestedSettings` the folder name it also reads settings,
 * skills and rules from further down: lib/clientRunner.js settingsWhy refuses the start when one of those files is not as in
 * the main checkout or on the base branch and the task does not own it. A project's own hook and MCP scripts outside .claude
 * are not compared. acceptEdits lets it change files in its worktree and its own work folder (folderArgs); what
 * the project's own permission rules do not allow is refused, since nobody can be asked, and counted in `denials`. The prompt goes on stdin: --add-dir takes every argument after it.
 */
const builder = Object.freeze({
  program: 'claude',
  script: '@anthropic-ai/claude-code/cli.js',
  envPass: Object.freeze(['CLAUDE_CONFIG_DIR']),
  settings: Object.freeze(['.claude', '.mcp.json']),
  nestedSettings: Object.freeze(['.claude']),
  /** @param {object} p the start file (lib/trackLauncher.js buildLaunchPayload) @returns {{ args: string[], input: string }} */
  command(p) {
    const x = dispatch(p);
    return {
      args: [
        '-p', '--output-format', 'stream-json', '--verbose',
        '--agent', x.subagent_type,
        '--permission-mode', 'acceptEdits',
        ...(EFFORTS.includes(p.effort) ? ['--effort', p.effort] : []),
        ...(x.model ? ['--model', x.model] : []),
        ...folderArgs(p),
      ],
      input: x.message,
    };
  },
  /**
   * One stream-json row as the runner reads it. `log` goes to the events file: kinds, names and numbers, never text.
   * `guarded` says whether the track agent is among the agents the session lists; a session that lists none says nothing,
   * and the runner then stops it at its first `work` (an assistant turn).
   */
  readEvent(raw, p) {
    const log = { kind: String(raw.type ?? 'unknown').slice(0, 40), ...(typeof raw.subtype === 'string' ? { subtype: raw.subtype.slice(0, 40) } : {}) };
    if (raw.type === 'system' && raw.subtype === 'init') {
      const listed = Array.isArray(raw.agents) && raw.agents.every((a) => typeof a === 'string') ? raw.agents : null;
      return {
        log,
        model: typeof raw.model === 'string' ? raw.model : null,
        session: typeof raw.session_id === 'string' ? raw.session_id : null,
        ...(listed ? { guarded: listed.includes(dispatch(p).subagent_type) } : {}),
      };
    }
    if (raw.type === 'assistant') {
      const tools = (Array.isArray(raw.message?.content) ? raw.message.content : []).filter((c) => c?.type === 'tool_use').map((c) => String(c.name).slice(0, 80));
      return { log: { ...log, ...(tools.length ? { tools } : {}) }, work: true };
    }
    if (raw.type !== 'result') return { log };
    const success = raw.subtype === 'success' && raw.is_error !== true;
    // Why it failed, in the client's words: `result`, or `errors` in a row that has no result text.
    const error = success ? '' : [raw.result, ...(Array.isArray(raw.errors) ? raw.errors : [])].filter((x) => typeof x === 'string').join('\n');
    const failure = success ? null : failureOf(raw, error);
    return {
      log,
      finished: true,
      success,
      ...(error ? { error } : {}),
      ...(failure ? { failure } : {}),
      session: typeof raw.session_id === 'string' ? raw.session_id : null,
      cost: Number.isFinite(raw.total_cost_usd) ? raw.total_cost_usd : null,
      usage: raw.usage && typeof raw.usage === 'object' ? raw.usage : null,
      denials: Array.isArray(raw.permission_denials) ? raw.permission_denials.length : null,
    };
  },
});

/** The only tools a helper session may have, and the ones that write, run something or start an agent, denied by name too. */
const READ_TOOLS = ['Read', 'Grep', 'Glob'];
const NOT_READ_ONLY = ['Bash', 'PowerShell', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Agent', 'Task'];

/** The frontmatter of an agent's file: the plugin's, or the project's for a custom helper and a vendored install. {} for none. */
function agentFields(role, agent, { bare = false, root = '' } = {}) {
  const own = require('node:path').join(root, require('../../queueHelpers.js').agentFile(role));
  const shipped = require('node:path').resolve(__dirname, '..', '..', '..', '..', '..', 'agents', `${role}.md`);
  for (const file of agent !== role ? [shipped] : bare ? [own] : [own, shipped]) {
    try {
      const { keys } = require('../../helperScan.js').readFrontmatter(require('node:fs').readFileSync(file, 'utf8').split(/\r?\n/));
      return { model: keys.model?.value ?? null, effort: keys.effort?.value ?? null };
    } catch {
      /* error-ignored: the next place; without the file the session's own list of agents stops the run */
    }
  }
  return {};
}

/**
 * HOST-REV-1: Claude Code started as a command, as a read-only helper (a reviewer, triage) for an orchestrator that is not
 * Claude Code (lib/reviewerStart.js). Flags from `claude --help`, 2.1.352, 2026-12-24.
 *
 * Read only by what the session has, not by what it is told: --tools gives it three reading tools, the others are denied by
 * name too (an agent file lists Bash), no MCP server is loaded, and dontAsk refuses what would need a yes. readEvent then
 * checks the tools and agents the session itself lists. The hooks and the project's deny rules stay on.
 */
const helper = Object.freeze({
  program: builder.program,
  script: builder.script,
  envPass: builder.envPass,
  /** The agent with the model and effort a Claude Code host would start it with: the config's model, else the agent file's. */
  settings(x) {
    const agent = x.bare ? x.role : require('../../projectRoot.js').agentRef(x.role);
    const file = agentFields(x.role, agent, x);
    const model = ('model' in x ? x.model : D().modelFor(x.role)) ?? file.model;
    const effort = x.effort ?? file.effort;
    return { agent, model: model && model !== 'inherit' ? model : null, effort: EFFORTS.includes(effort) ? effort : null };
  },
  /** @param {object} p the run file (lib/reviewerStart.js) @returns {{ args: string[], input: string }} */
  command(p) {
    return {
      args: [
        '-p', '--output-format', 'stream-json', '--verbose',
        '--agent', p.agent,
        '--permission-mode', 'dontAsk',
        '--tools', READ_TOOLS.join(','),
        '--disallowed-tools', NOT_READ_ONLY.join(','),
        '--strict-mcp-config',
        ...(p.effort ? ['--effort', p.effort] : []),
        ...(p.model ? ['--model', p.model] : []),
        // The review package, and the plugin's own docs the security reviewer's prompt points at.
        '--add-dir', require('node:path').dirname(p.prompt_file), require('node:path').resolve(__dirname, '..', '..', '..', '..', '..'),
      ],
      input: p.input,
    };
  },
  /** One stream-json row: as the builder's, with `agent` and `readOnly` from the session's first row and the answer's `text`. */
  readEvent(raw, p) {
    const e = builder.readEvent(raw, {});
    if (raw.type === 'system' && raw.subtype === 'init') return { ...e, agent: Array.isArray(raw.agents) && raw.agents.includes(p.agent), readOnly: Array.isArray(raw.tools) && raw.tools.every((t) => READ_TOOLS.includes(t)) };
    return e.finished ? { ...e, text: typeof raw.result === 'string' ? raw.result : null } : e;
  },
});

/**
 * The start for a text a stranger wrote (lib/issueCheck.js). `proven`: it was run on the installed program (2.1.358): the
 * session had the three tools and no other, and a file outside its folder was refused to each of them. Only an adapter with
 * `proven: true` may hold such a reader. What holds it: --restricted keeps the file tools in the folder it starts in and
 * reads no user or project settings, --safe-mode loads no CLAUDE.md, skills, hooks, plugins or agents, and nothing is saved.
 * A program too old to know one of the flags does not start. No --add-dir, ever: it would widen the folder.
 *
 * `withoutTools`: the same start with no tool at all, for a job that needs none (lib/issueAssess.js). There a session that
 * lists any tool is not `readOnly`, and any call is `strange`.
 *
 * With a `schema` (--json-schema) the session has one tool more, ANSWER_TOOL: the call of it is the answer, and it reads and
 * writes nothing. It is let through here only, and only when a schema was given; READ_TOOLS is the helpers' list too.
 */
const ANSWER_TOOL = 'StructuredOutput';
const readerStart = Object.freeze({ title: 'Claude Code', program: builder.program, script: builder.script, envPass: builder.envPass });
const readerArgs = ({ model, schema }, tools) => [
  '-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
  '--restricted', '--safe-mode', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome',
  '--permission-mode', 'dontAsk', '--effort', 'medium', '--model', model,
  ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
  '--tools', tools.join(','), '--disallowed-tools', [...NOT_READ_ONLY, ...READ_TOOLS.filter((t) => !tools.includes(t))].join(','),
];
/**
 * One stream-json row: as the helper's, with `readOnly` on the session's first row (only `tools`, all or some of them, the
 * tool for the answer when there is a schema, and no MCP server), `calls` (the tools an assistant turn asks for, less that
 * one), `strange` (one of them is not in `tools`), `cut` (no whole answer: it hit its limit, or the client gave up on its form) and `answer` (the structured one, or null).
 */
function readerEvent(raw, tools, schema) {
  if (raw.type === 'system' && raw.subtype === 'init') {
    const listed = Array.isArray(raw.tools) ? raw.tools : null;
    // Without reading tools a schema's tool must be there, and be the only one: a session with none could not answer.
    const own = listed?.filter((t) => !(schema && t === ANSWER_TOOL)) ?? [];
    const fits = tools.length ? own.length > 0 : listed?.length === (schema ? 1 : 0);
    return { ...helper.readEvent(raw, {}), readOnly: fits && own.every((t) => tools.includes(t)) && Array.isArray(raw.mcp_servers) && !raw.mcp_servers.length };
  }
  const e = helper.readEvent(raw, {});
  const calls = (e.log?.tools ?? []).filter((t) => !(schema && t === ANSWER_TOOL));
  const content = raw.type === 'assistant' && Array.isArray(raw.message?.content) ? raw.message.content : [];
  // A tool that runs at Anthropic (a web search) comes as a block of its own kind.
  const strange = calls.some((t) => !tools.includes(t)) || content.some((c) => !['text', 'thinking', 'redacted_thinking', 'tool_use'].includes(c?.type));
  return { ...e, calls: calls.length, strange, cut: raw.stop_reason === 'max_tokens' || raw.subtype === 'error_max_structured_output_retries', ...(e.finished ? { answer: raw.structured_output ?? null } : {}) };
}
const reader = Object.freeze({
  proven: true,
  ...readerStart,
  command: (x) => readerArgs(x, READ_TOOLS),
  readEvent: (raw, { schema = null } = {}) => readerEvent(raw, READ_TOOLS, schema),
  withoutTools: Object.freeze({
    ...readerStart,
    command: (x) => readerArgs(x, []),
    readEvent: (raw, { schema = null } = {}) => readerEvent(raw, [], schema),
  }),
});

/**
 * XREVIEW-OTHER-MODEL-1: the adversarial review (lib/advReview.js) when another client leads the queue; when Claude Code leads,
 * the session starts its own agent instead. The tools are the helper's, and so are the model and effort (those of the
 * reviewer's agent file). It names no agent: it starts in the package folder, where the project's own agents are not known.
 * The prompt comes right after -p, since that run gets no stdin and --tools takes every argument after it. `reviewNote`: what is
 * said of such a run; not of the session's own agent (lib/advReview.js noteOf, lib/routeTable.js notesOf).
 */
const reviewNote = 'the code is sent to Anthropic. Its tools can only read, and it is started with rules that keep it out of .env files, key files and privatePaths in the project (Codex and Antigravity are only told to stay out). These rules are not tested with a real Claude Code, and neither is that it cannot reach other files on this machine, so count on it that it can.';
const reviewReady = () => ({ ok: true, reason: null });

/**
 * Files with secrets by their names, closed wherever they are in the project (lib/ownedFilesAdd.js TRACK_SECRET_FILE; board.key is one of them).
 * Exported as secretNames: the copy a reader gets (lib/issueCheck.js) is made without them. A data file is one when secret(s) or
 * credential(s) stands as a word anywhere in its name; secretStore.js and secretary.json are not.
 */
const SEP = '[-_. ]';
const DATA_FILES = ['json', 'yml', 'yaml', 'toml', 'ini', 'properties'];
const wordIn = (word, ext) => [`${word}.${ext}`, `${word}${SEP}*.${ext}`, `*${SEP}${word}.${ext}`, `*${SEP}${word}${SEP}*.${ext}`];
const SECRET_NAMES = [
  '.env', '.env.*', '*.env', '.envrc', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  '.npmrc', '.netrc', '.pypirc', '.git-credentials', '.pgpass', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs',
  'credentials',
  ...DATA_FILES.flatMap((x) => ['secret', 'credential'].flatMap((w) => [...wordIn(w, x), `${w}s*.${x}`, `*${w}s.${x}`, `*${SEP}${w}s${SEP}*.${x}`])),
];

/**
 * The Read rules (Claude Code holds Grep and Glob to them too) that close the secret files and the `closed` paths below `root`, also in
 * the worktrees there. They go on the command line: with -p a settings file with a fault is ignored without a word. null when a
 * rule could not say the path as it is (a pattern character, a parenthesis, a network path): then the folder is not given.
 */
function closedReads(root, closed) {
  const path = require('node:path');
  if (!Array.isArray(closed)) return null;
  const own = path.resolve(root);
  const bases = new Set([own]);
  try {
    bases.add(require('node:fs').realpathSync.native(own)); // a rule on a link does not have to hold for the folder it leads to
  } catch {
    /* error-ignored: a folder that cannot be resolved has no second name to close */
  }
  const rules = [];
  for (const base of bases) {
    const at = (path.sep === '\\' ? base.replace(/\\/g, '/') : base).replace(/^([A-Za-z]):/, (_, c) => `/${c.toLowerCase()}`).replace(/\/$/, '');
    if (at.startsWith('//') || [at, ...closed].some((p) => /[()[\]*?\\]/.test(p))) return null;
    rules.push(...SECRET_NAMES.map((n) => `${at}/**/${n}`));
    for (const tree of [at, `${at}/.claude/worktrees/*`]) rules.push(...closed.flatMap((p) => [`${tree}/${p}`, `${tree}/${p}/**`]));
  }
  return rules.map((r) => `Read(/${r})`);
}

/**
 * `root` with `closed`: the project folder it may read around in, and the paths there it may not (lib/advReview.js aroundOf).
 * `effort`: the user's own choice, before the one in the agent file.
 */
function reviewRun({ prompt, model, effort: chosen = null, root = null, closed = null }) {
  const deny = root ? closedReads(root, closed) : null;
  const own = helper.settings({ role: require('../../advReview.js').REVIEWER });
  const effort = chosen ?? (own.effort === 'low' ? 'medium' : own.effort);
  return {
    command: helper.program,
    script: helper.script,
    envPass: [...helper.envPass],
    args: [
      '-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'dontAsk',
      '--tools', READ_TOOLS.join(','), '--disallowed-tools', NOT_READ_ONLY.join(','), ...(deny ?? []), '--strict-mcp-config',
      ...(effort ? ['--effort', effort] : []),
      ...(model ?? own.model ? ['--model', model ?? own.model] : []),
      // The assignment asks for the code around the changes, and dontAsk refuses a read outside the folder it starts in.
      ...(deny ? ['--add-dir', root] : []),
    ],
  };
}

/** The answer in the events of such a run: { text, failure, error }, as in ../antigravity/index.js. A session with a tool that is not one of the three gives none. */
function reviewAnswer(output) {
  for (const line of String(output ?? '').split(/\r?\n/)) {
    let raw;
    try {
      raw = JSON.parse(line);
    } catch {
      continue; // error-ignored: no event; without a result below the run has failed
    }
    if (!raw || typeof raw !== 'object') continue;
    const e = helper.readEvent(raw, {});
    if (e.readOnly === false) return { text: '', failure: 'error', error: 'the session had tools that can write' };
    if (!e.finished) continue;
    const failure = e.failure ?? (e.success ? (e.text?.trim() ? null : 'no-final-message') : 'error');
    return { text: failure ? '' : e.text, failure, error: e.error ?? null };
  }
  return { text: '', failure: 'no-result', error: null };
}

module.exports = {
  id: 'claude',
  builder,
  helper,
  reader,
  secretNames: SECRET_NAMES,
  reviewReady,
  reviewNote,
  reviewRun,
  reviewAnswer,
  signIn: 'claude, then /login',
  wakeLines,
  scheduleLines,
  // Optional: a fix round can continue the agent that delivered (lib/fixRound.js). An adapter without it always gets a
  // new agent for a fix round.
  get continueLine() {
    return D().continueLine;
  },
  capabilities,
  dispatch,
  fillEntry,
  agentLabel,
  startLine,
  resumeLine,
  // The agents for one orchestrator turn: tracks from dispatch and the Claude helpers (reviewers, triage).
  get sameTurnBlock() {
    return D().sameTurnBlock;
  },
  // HN-4: the header sameTurnBlock opens with, which agent lines are its own, and the tool a running agent is messaged with.
  get dispatchHeader() {
    return D().SAME_TURN;
  },
  get isDispatchLine() {
    return D().isDispatchLine;
  },
  get relayWord() {
    return D().relayWord;
  },
  // The Claude pieces of the mission text (tool names, how to report, context advice): ./mission.js.
  get missionAddendum() {
    return require('./mission.js').missionAddendum;
  },
  // Where the transcripts live and how the core finds and reads them (folder, slug, agent files, tail): ./transcript.js.
  get transcripts() {
    return require('./transcript.js');
  },
  // The hook and status line payloads in the core's names, and the hook answers: ./hookInput.js.
  get hooks() {
    return require('./hookInput.js');
  },
  // One transcript row as the event the core reads (usage, content blocks, handback, compaction, API error): ./entries.js.
  get entries() {
    return require('./entries.js');
  },
  // The format canary (W4): what the last rows of a transcript hold that the adapter does not expect, no content: ./canary.js.
  get canary() {
    return require('./canary.js');
  },
  // Which tool calls are real work and which are bookkeeping, waiting or reads (SPINNING, lib/trackSpin.js): ./work.js.
  get work() {
    return require('./work.js');
  },
};
