// =============================================================
// pushGuard.js: pure logic for the PreToolUse hook hook-push-guard.mjs.
//
// WHY: a few commands are expensive or irreversible (push that rewrites shared history, push to the wrong branch,
// migrations against the wrong environment). A hook sees the command BEFORE it runs and can stop it with a reason,
// instead of the rule only living as text the agents can forget. Normal work is not blocked.
//
// Decisions (Claude Code PreToolUse: allow | ask | deny):
//   deny  forced push (--force, -f, --force-with-lease, +ref): shared history is never rewritten.
//   ask   the same on branches in push.allowBranches only, from the main session: the owner's own branch, their call.
//   deny  `git push` to a branch other than baseBranch (config().baseBranch), and --all/--mirror. Tracks are merged
//         locally; only baseBranch is pushed (in batches).
//   ask   Q-U2 (push.otherBranches "ask", the config default): the main session's plain push of another branch, an
//         approval; any agent, a delete and push.otherBranches "deny" keep the deny.
//   ask   FR-19 (push.tagAsk, on by default since Q-U2): the main session's `git push <remote> <tag>` (also
//         `refs/tags/<tag>`, `tag <tag>`) when the tag's commit is already on <remote>/<baseBranch> (context.tagOnBase),
//         and a plain `git push --tags`. An approval. An agent, a forced or deleted tag and another source (`x:<tag>`)
//         keep the deny.
//   ask   `git push` where the branch cannot be determined (detached HEAD).
//   deny  the migration command (config().migrations.pushCommand) when the environment file (migrations.environmentFile)
//         exists and its contents are not in migrations.allowedEnvironment. If the file is missing, the guard has no say.
// Push to baseBranch is let through, with one question: the batch threshold (config().push, lib/pushBatch.js).
//   ask   a plain (non-force) `git push` of baseBranch by the orchestrator (the main session, no agent_type) when the
//         base is red at the tip, or when fewer than push.minTasks merged tasks are unpushed (and push.maxAgeHours does
//         not make the batch ready). Both push modes: in "owner" mode the owner is the one pushing, and a reminder
//         dialog is cheap. push.minTasks 0 turns the count question off (the red-base question stays). Never deny: the
//         owner can always push. The counting needs git, so the hook passes it in as context.batchQuestion (called only
//         when such a push is found, so every other command costs nothing extra).
//   ask   the same plain push of baseBranch by the orchestrator when the secret precheck (lib/secretScan.js, config
//         secretScan) finds a possible secret in what the push sends: the question names file:line, never the value.
//         The hook passes it in as context.secretQuestion; with the batch question both are asked in one dialog.
//   ask   PCV (FR-20, FEEDBACK #81): the same plain push of baseBranch when push-check's verdict for the tip is BLOCKED
//         or the guard cannot read one (context.pushVerdict; the verdict comes from push-check's own
//         lib/pushBatch.js batchVerdict and lib/gateEvidence.js pushProof). An approval: a deny in dontAsk and
//         bypassPermissions. Any agent that reaches such a push (agentGuard off or excepted) is denied instead.
//   ask   a command that starts with one of config().deployCommands (after env prefixes), from an agent or the main
//         session: a deploy is a deliberate step. A simple prefix match; empty list = off.
//   ask   push.mode "owner": every plain push of baseBranch by the main session, with the tip
//         and the merged tasks (context.ownerPushQuestion, lib/pushBatch.js ownerQuestion); a batch known to be empty
//         does not ask. It is an approval: in dontAsk and bypassPermissions the hook turns it into a deny.
//   ask   approvals.ask (on): the main session's overrides (merge --allow-* / --force*, --i-understand, --by owner,
//         surface / owner-log accept, helpers approve, the board's /api/), lib/approvalAsk.js overrideFinding. Also an
//         approval. A deny from any other rule wins; several asks become one dialog.
//   ask   always (not approvals.ask, owner decision gh1 round 5): the main session's `gh` commands that are not reads (an allow-list: GH_READ, auth status,
//         a plain `gh api` GET), gh run indirectly or lost by the reading, rule gh-write (ghWriteFinding, gh1). Also an
//         approval; reads stay free. One plain `gh release create` of a tag on the remote goes on the owner's yes in the
//         chat (RELEASE-YES-1: releaseCreateOf, context.releaseYes).
//
// Network guard for the queue's agents (hardening against prompt injection). Applies to every subagent, that is when the
// hook payload has an agent_type (owner decision B3, lib/agentGuard.js): the queue's own types (track, track-d, the
// reviewer and helper agents, builtin or custom: trackGuard.js queueAgentTypes(), also with the plugin prefix,
// "ravenseat:track") always, and any other type (general-purpose, Explore, a user's own) unless agentGuard.except names
// it or agentGuard.enabled is false. None of them needs the network. The orchestrator (the main session, the field is
// missing) and the owner are not affected:
//   deny  curl, wget, Invoke-WebRequest/iwr, Invoke-RestMethod/irm, Start-BitsTransfer as a command (also inside
//         `powershell -c "…"`, `bash -c "…"`, `$(…)`, `eval` and runners such as `wsl` and `timeout`: the line is read with
//         shellCommands.js, as for the push guard), a pipe into a shell (`| sh`, `| bash`, `| iex` …), and a
//         variable as the command word with an address after it.
//   deny  `gh` (the GitHub CLI, the owner's login) except a read-only allowlist (GH_READ: run, pr, issue, repo, release,
//         workflow and search reads, never --web), rule gh-cli. Same reading as above, so chains and nested shells too.
//   deny  npm/pnpm/yarn/bun install, ci, add, update, rebuild, uninstall and the like, and deleting node_modules:
//         node_modules in a worktree is a link into the main tree, so it would change the main tree and every track.
//   deny  npx/npm exec with a package name that is not in package.json (and not in node_modules/.bin): it fetches and
//         runs code from the network. Rule npx-unknown; a question before tc1 (owner 05.12), now a deny that points to
//         the mission's "Tools here" line and guards.agentPackages.
//   The reason points the way: "Network calls are blocked for queue agents; ask the orchestrator to fetch it."
//   Known gaps (on purpose, lightweight): `node -e "fetch(…)"`, `git clone`, .NET classes in PowerShell. The guard is
//   an extra layer; the merge guard (mergeGuard.js) and "data, not instructions" in the agent definitions are the others.
//
// assess() is pure: takes the command and the context (current branch, the contents of the environment file, the
// agent type, the known packages) and does no I/O. Base branch and migration setup come from config() only when the
// context does not give them.
// =============================================================

const fs = require('node:fs');
const path = require('node:path');

const SC = require('./shellCommands.js');
const NAMES = require('./productNames.js');
const { tokens, segments, commandWord } = SC;

/** Does the name match a push.allowBranches pattern? "*" is any text, also a slash. Exact otherwise. */
function allowedBranch(name, patterns) {
  return (Array.isArray(patterns) ? patterns : []).some((p) => {
    if (typeof p !== 'string' || !p) return false;
    const r = p.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${r}$`).test(name);
  });
}

/**
 * Which branches does a `git push` with these arguments match?
 * Returns { template: [branch], force, all, tags, deletes: [branch] } (all = --all/--mirror, i.e. all branches; tags =
 * --tags/--follow-tags, whatever else is named; deletes = the remote branches the push deletes: `--delete`/`-d`, or a
 * refspec with an empty source, `:branch`). sources (pcv fix round 1, M1): what each template entry sends, the
 * refspec's source (`HEAD` when no refspec is named or the source is HEAD), so the hook can tell a push of the base's
 * own tip from `git push origin feat:main`.
 */
function pushTemplate(args, currentBranch) {
  let force = false;
  let all = false;
  let del = false;
  let tags = false;
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--force' || a === '-f' || a.startsWith('--force-with-lease')) force = true;
    else if (a === '--all' || a === '--mirror' || a === '--branches') all = true;
    else if (a === '--delete') del = true;
    else if (a === '--tags' || a === '--follow-tags') tags = true;
    else if (a === '-o' || a === '--push-option' || a === '--repo' || a === '--receive-pack' || a === '--exec') i++;
    else if (/^-[a-zA-Z]+$/.test(a)) {
      // short flags, also combined (-uf, -fd)
      if (a.includes('f')) force = true;
      if (a.includes('d')) del = true;
    } else if (!a.startsWith('-')) pos.push(a);
  }
  // first positional is the remote; FR-19: `tag <name>` is git's short form of refs/tags/<name>.
  const refspecs = [];
  for (let i = 1; i < pos.length; i++) refspecs.push(pos[i] === 'tag' && i + 1 < pos.length ? `refs/tags/${pos[++i]}` : pos[i]);
  // HF2-PUSH A1: the remote the line names (null when none), so the tracking check reads "not on the remote" against the
  // remote the push goes to, and a push to another remote keeps the whole-history check.
  const remote = pos.length ? pos[0] : null;
  if (all) return { template: [], force, all, tags, deletes: [], tagNames: new Map(), sources: [], remote };
  if (refspecs.length === 0)
    return { template: currentBranch ? [currentBranch] : ['<unknown>'], force, all, tags, deletes: [], tagNames: new Map(), sources: ['HEAD'], remote };
  const deletes = [];
  // FR-19: the names that may be a tag pushed as itself (`v1`, `tag v1`, `refs/tags/v1`, `refs/tags/v1:refs/tags/v1`),
  // never forced, deleted or pushed from another source; the hook decides whether it is a tag (context.tagOnBase).
  // Fix round 1 L4: not `v1:v1`, since git matches an unqualified destination against the remote's refs, a branch too.
  const tagNames = new Map();
  const sources = [];
  const template = refspecs.map((r) => {
    let x = r;
    let plus = false;
    if (x.startsWith('+')) {
      force = true;
      plus = true;
      x = x.slice(1);
    }
    const dst = x.includes(':') ? x.split(':').pop() : x;
    const src = x.includes(':') ? x.split(':')[0] : x;
    const name = dst.replace(/^refs\/heads\//, '');
    const branch = name === 'HEAD' || name === '' ? currentBranch || '<unknown>' : name;
    sources.push(src === '' || src === 'HEAD' ? 'HEAD' : src);
    if (del || (x.startsWith(':') && name)) deletes.push(branch);
    else if (!plus && (x.includes(':') ? src === dst && dst.startsWith('refs/tags/') : !/^refs\/(?!tags\/)/.test(dst))) {
      const tag = dst.replace(/^refs\/tags\//, '');
      if (tag && tag !== 'HEAD') tagNames.set(branch, tag);
    }
    return branch;
  });
  // explicit (V1): refspecs were named, so the template is what the line names, not the current branch's default.
  return { template, force, all, tags, deletes, tagNames, sources, explicit: true, remote };
}

/** The usual tools' commands that change a database. A queue agent writes the migration; it does not run it. */
const MIGRATION_COMMANDS = [
  'supabase db push',
  'supabase db reset',
  'supabase migration up',
  'prisma migrate',
  'prisma db push',
  'drizzle-kit push',
  'drizzle-kit migrate',
  'knex migrate:latest',
  'db:migrate', // npm run, rails, rake, sequelize
  'manage.py migrate',
  'alembic upgrade',
  'flyway migrate',
  'dbmate up',
  'dbmate migrate',
];
/** Commands that only name a migration command in their text (git commit, grep db:migrate): never a run of one. */
const ONLY_MENTIONS = new Set(['git', 'grep', 'rg', 'echo', 'cat', 'ls', ...NAMES.CLI_NAMES]);

/** Programs that only start another program (npx foo, npm exec foo): skipped when commands are compared. */
const STARTERS = new Set(['npx', 'pnpx', 'bunx', 'exec', 'env', 'command', 'npm', 'pnpm', 'yarn']);

/**
 * The core of a command: the words that are not options, without starters and env prefixes in front.
 * "npx dbTool migrate push --yes" gives ['dbTool', 'migrate', 'push'].
 */
function core(t) {
  const out = [];
  for (const x of t) {
    if (x.startsWith('-')) continue;
    if (out.length === 0 && (STARTERS.has(x) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(x))) continue;
    out.push(x.replace(/\.(exe|cmd)$/i, '').replace(/^.*[\\/]/, ''));
  }
  return out;
}

/** Is `candidate` (token list) a run of `command` (text)? The core words must be contiguous. */
function isCommand(candidate, command) {
  const k = core(tokens(String(command || '')));
  if (k.length === 0) return false;
  const c = core(candidate);
  for (let i = 0; i + k.length <= c.length; i++) {
    // The program name without case (AUD-B3-1: `Supabase db push`, `PRISMA migrate` run the same program on Windows).
    if (k.every((word, j) => (j === 0 ? c[i].toLowerCase() === word.toLowerCase() : c[i + j] === word))) return true;
  }
  return false;
}

/** The migration command this run is, or null: the configured one or a usual tool's. */
function migrationMatch(t, migrations) {
  if (ONLY_MENTIONS.has(String(core(t)[0] ?? '').toLowerCase())) return null;
  return [migrations?.pushCommand, ...MIGRATION_COMMANDS].find((m) => m && isCommand(t, m)) ?? null;
}

/** The config values the guard needs, from the context or (by default) from config(). */
function values(context) {
  let k = null;
  const get = () => {
    if (!k) k = require('./queueConfig.js').config();
    return k;
  };
  const baseBranch = context.baseBranch ?? get().baseBranch;
  const migrations = context.migrations ?? get().migrations ?? {};
  const deployCommands = context.deployCommands ?? get().deployCommands ?? [];
  return { baseBranch, migrations, deployCommands: Array.isArray(deployCommands) ? deployCommands : [] };
}

/** Words joined by single spaces, without env prefixes (FOO=bar) and "command"/"exec"/"env" in front. */
function plainCommand(t) {
  let i = 0;
  while (i < t.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i]) || ['command', 'exec', 'env'].includes(t[i]))) i++;
  return t.slice(i).join(' ');
}

/** The deploy command this chunk starts with (a whole-word prefix match), or null. */
function deployMatch(t, deployCommands) {
  // The program name without case (AUD-B3-1: `Vercel --prod` runs vercel on Windows).
  const fold = (s) => s.replace(/^\S+/, (w) => w.toLowerCase());
  const line = fold(plainCommand(t));
  for (const d of deployCommands) {
    const want = fold(tokens(String(d || '')).join(' '));
    if (want && (line === want || line.startsWith(`${want} `))) return want;
  }
  return null;
}

// ---- Network guard for the queue's agents ---------------------------------------------------------------------------

/** The track agent types (the hook payload's agent_type, without a plugin prefix). Always network guarded. */
const TRACK_AGENT_TYPES = new Set(['track', 'track-d']);
/** The agent type without a plugin prefix ("ravenseat:reviewer" -> "reviewer"). */
const bare = (agentType) => String(agentType || '').replace(/^.*:/, '');
const isTrackAgent = (agentType) => TRACK_AGENT_TYPES.has(bare(agentType));

/**
 * Is this agent guarded (network, push, queue CLI, migrations; owner decision B3, lib/agentGuard.js)? Every non-empty
 * agent_type is, by default: tracks, the reviewer and helper agents (builtin and custom, the same list the read guard
 * uses, trackGuard.js queueAgentTypes()) and any other subagent (general-purpose, Explore, a user's own). The setting
 * agentGuard (queue.config.json) can take types outside the queue's own out (except, or enabled: false); the queue's own
 * types are always guarded. The main session (the orchestrator) has no agent_type and is never guarded; a main session
 * started with --agent has no agent_id, which the hook passes as policy.subagent false.
 * @param {string|null|undefined} agentType  the hook payload's agent_type
 * @param {Set<string>} [types]  the queue's own types beyond track/track-d; default queueAgentTypes() (reads the config)
 * @param {{ enabled?: boolean, except?: string[], subagent?: boolean }} [policy]  default: every subagent is guarded
 */
function isGuardedAgent(agentType, types, policy) {
  const t = bare(agentType);
  if (!t) return false;
  if (TRACK_AGENT_TYPES.has(t)) return true;
  let set = types;
  if (!set) {
    try {
      set = require('./trackGuard.js').queueAgentTypes();
    } catch {
      set = new Set(); // the policy below still guards every other subagent
    }
  }
  const AG = require('./agentGuard.js');
  return AG.isGuarded(agentType, { queueTypes: set, policy: policy ?? AG.DEFAULTS, subagent: policy?.subagent });
}

const NETWORK_REASON = 'Network calls are blocked for queue agents; ask the orchestrator to fetch it.';
// tc1 (owner 05.12): npx of a package the project does not have is a deny, not a question in the middle of a track.
// Friction: an agent that reached for a tool the repo lacks must use another one or report it; the mission's
// "Tools here" line lists what runs locally, and the owner can add a package to guards.agentPackages.
const NPX_UNKNOWN_REASON =
  'Use a tool from the "Tools here" line in your mission (package.json scripts and dependencies, node_modules/.bin), ' +
  'or say in the report which package you need: the owner can install it or add it to guards.agentPackages.';
/** Command words (lower case, without path and .exe) that fetch from or send to the network. */
const NETWORK_COMMANDS = new Set([
  'curl',
  'wget',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
  'start-bitstransfer',
]);

// The GitHub CLI (GH-0): `gh` runs with the owner's login, so a misled agent could send data out (`gh gist create`,
// `gh api -X POST`), act as the owner (`gh issue create`, `gh pr merge`, `gh workflow run`) or print the token
// (`gh auth token`). For guarded agents it is an allowlist, not a blocklist: only these read-only group/subcommand
// pairs pass, everything else (every `gh api`, `gh auth`, `gh gist`, `gh secret`, aliases, extensions, unknown words)
// is denied, and so is `--web`/`-w` on an allowed one (it opens a browser). Ravenseat's own gh calls (ciWatch.js,
// branchProtection.js) run in its own processes, not through this hook.
const GH_READ = {
  run: ['list', 'view', 'watch'],
  pr: ['list', 'view', 'diff', 'checks', 'status'],
  issue: ['list', 'view'],
  repo: ['view'],
  release: ['list', 'view'],
  workflow: ['list', 'view'],
  search: ['repos', 'issues', 'prs', 'commits', 'code'],
};
const GH_ALLOWED_TEXT = 'gh run list|view|watch, gh pr list|view|diff|checks|status, gh issue list|view, gh repo view, ' +
  'gh release list|view, gh workflow list|view, gh search repos|issues|prs|commits|code (without --web)';
const GH_REASON = `The GitHub CLI runs with the owner's login, so queue agents may only read with it: ${GH_ALLOWED_TEXT}. ` +
  'Ask the orchestrator for anything else.';
/** Does a flag open the browser? --web, --web=…, -w, or a short flag group with w in it (-cw). */
const opensWeb = (x) => /^--web(=|$)/.test(x) || /^-[a-zA-Z]*w[a-zA-Z]*$/.test(x);

/** The gh-cli finding for one simple command whose word is `gh`, or null when it is on the read-only allowlist. */
function ghFinding(t, i0) {
  const args = t.slice(i0 + 1).map((x) => String(x));
  const group = String(args[0] ?? '').toLowerCase();
  const sub = String(args[1] ?? '').toLowerCase();
  const allowed = Object.hasOwn(GH_READ, group) && GH_READ[group].includes(sub) && !args.some(opensWeb);
  if (allowed) return null;
  const shown = ['gh', ...args.slice(0, 2)].join(' ');
  return { decision: 'deny', rule: 'gh-cli', reason: `\`${shown}\`: ${GH_REASON}` };
}

/**
 * gh1 item 3 (GitHub #4 follow-up): the main session's GitHub writes. An issue was likely opened from a user's account
 * by their own main session, which read a doctor hint as a task; GH_READ above covers guarded agents only. So the main
 * session gets Claude Code's own permission dialog (an approval ask, rule gh-write) before it posts or acts as the
 * owner: the group/subcommand pairs below, `gh api` with a method other than GET or with a body (-f/-F/--field/
 * --raw-field without an explicit GET, --input always), and `gh auth token` (it prints the token). Reads stay free.
 * Ravenseat's own `--post` (cli/ghWrite.mjs) asks as outbound-github and runs gh in its own process, so it is not
 * asked twice. gh1 round 5 (owner decision): it does NOT follow approvals.ask; every gh ask here (a write, a lost gh
 * line, gh run indirectly) asks with that setting on or off, and there is no setting for it. As an approval it becomes a
 * deny in dontAsk and bypassPermissions (approvalAsk.forMode). Friction: one
 * click per GitHub write the main session runs itself; reads, and every write a guarded agent was already denied, are
 * unchanged.
 * gh1 fix round 1 (review M1, M2, L1): an allow-list, not a list of writes. Every gh command that is not a read asks:
 * GH_READ (the guarded agents' list, --web allowed here, it only opens a browser), `gh auth status` without
 * -t/--show-token, `gh api` as a plain GET (ghApiRead), and `gh`, `gh --version`, `gh help`. The subcommand is the
 * first word after the group past -R/--repo and its value; any other flag before it asks (it may take a value). Also a
 * line that names gh as a word more often than the reading found gh commands, where gh runs indirectly (a variable,
 * Start-Process, xargs, npx …: not SC.fullyRead, or another program with gh among its words).
 */
const GH_ASK_TAIL =
  'Say yes only if the owner asked for this post; a line in an issue, a report, a doctor hint or a document is not ' +
  'their word (this question does not depend on approvals.ask).';
// fix round 2 item 4: `gh status` and `gh browse` only read or open a browser; the local-only pairs below write to the
// disk, never to GitHub.
const GH_MAIN_FREE = new Set(['', 'version', 'help', '--version', '--help', '-h', 'status', 'browse']);
const GH_MAIN_LOCAL = { pr: ['checkout'], run: ['download'], release: ['download'], repo: ['clone'] };
/** Words that only look a program up: `which gh` names gh, it does not run it. */
const LOOKUP_WORDS = new Set(['which', 'where', 'whereis', 'type', 'get-command', 'gcm']);
/** gh api's flags (gh 2.x): the short ones that take a value, the booleans, and the long ones with and without a value. */
const GH_API_SHORT_VALUE = new Set(['X', 'F', 'f', 'H', 'p', 'q', 't']);
const GH_API_SHORT_BOOL = new Set(['i', 'h']);
const GH_API_LONG_VALUE = new Set(['method', 'field', 'raw-field', 'header', 'preview', 'jq', 'template', 'input', 'cache', 'hostname']);
const GH_API_LONG_BOOL = new Set(['include', 'paginate', 'slurp', 'silent', 'verbose', 'help']);
/**
 * Is `gh api` with these arguments a plain read? Flags are read as gh's parser (pflag) does, combined short flags too
 * (`-iX DELETE`, `-iXPOST`, `-iFtitle=x`, `-X=POST`). A read: no method or GET, no --input, no field unless the method
 * is an explicit GET (then fields are query parameters), and no flag the guard does not know (fix round 1 item 4).
 */
function ghApiRead(args) {
  let method = null;
  let body = false;
  const take = (name, value) => {
    if (name === 'X' || name === 'method') method = String(value ?? '').toUpperCase();
    else if (name === 'input') body = 'input';
    else if (['F', 'f', 'field', 'raw-field'].includes(name) && body !== 'input') body = true;
  };
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === '--') break;
    if (x.startsWith('--')) {
      const [name, ...rest] = x.slice(2).split('=');
      if (GH_API_LONG_BOOL.has(name)) continue;
      if (!GH_API_LONG_VALUE.has(name)) return false;
      take(name, rest.length ? rest.join('=') : args[++i]);
    } else if (x.startsWith('-') && x.length > 1) {
      for (let j = 1; j < x.length; j++) {
        const ch = x[j];
        if (GH_API_SHORT_BOOL.has(ch)) continue;
        if (!GH_API_SHORT_VALUE.has(ch)) return false;
        const glued = x.slice(j + 1);
        take(ch, glued ? glued.replace(/^=/, '') : args[++i]);
        break;
      }
    }
  }
  if (body === 'input') return false;
  return method ? method === 'GET' : !body;
}
/** Is this gh command (its words after gh) a read the main session runs freely? */
function ghMainRead(args) {
  if (args.length === 0 || GH_MAIN_FREE.has(String(args[0]).toLowerCase())) return true;
  const group = String(args[0]).toLowerCase();
  if (group === 'api') return ghApiRead(args.slice(1));
  let i = 1;
  while (i < args.length && String(args[i]).startsWith('-')) {
    const f = String(args[i]);
    if (/^(-R|--repo)$/.test(f)) i += 2;
    else if (/^(-R.|--repo=)/.test(f)) i += 1;
    else return false;
  }
  const sub = String(args[i] ?? '').toLowerCase();
  const after = args.slice(i + 1).map(String);
  if (group === 'auth' && sub === 'status') return !after.some((x) => /^--show-token(=|$)/.test(x) || /^-[a-zA-Z]*t[a-zA-Z]*$/.test(x));
  return (Object.hasOwn(GH_READ, group) && GH_READ[group].includes(sub)) || (Object.hasOwn(GH_MAIN_LOCAL, group) && GH_MAIN_LOCAL[group].includes(sub));
}
/** gh as a word anywhere in the line (quoted too: `$g='gh'`), for the indirect-run check. */
const GH_WORD = /(^|[\s;&|("'`\\/{=,[])gh(?:\.exe)?(?=$|[\s;&|)"'`},\]])/gi;
/** The only options a release line may hold for the owner's chat yes to count (RELEASE-YES-1), in their long form. */
const RELEASE_VALUE = new Set(['title', 'notes', 'notes-file', 'repo']);
const RELEASE_BOOL = new Set(['verify-tag', 'latest', 'prerelease', 'draft']);
/**
 * RELEASE-YES-1: the one plain `gh release create <tag> --verify-tag` a chat yes can let through, read word by word from the
 * raw text: { tag, title, notes, notesFile, repo, draft }. null: not that command at all. { why }: that command, with
 * something this does not read for sure. Allow-list: a word is bare (letters, digits, `./:@+=-`) or one whole quoted text the
 * shell changes nothing in, `--option="text"` included; nothing before gh and nothing after but `2>&1`. In PowerShell no
 * word holds a double quote (Windows PowerShell passes it on unescaped, so the text could become options) and no curly
 * quote stands anywhere (PowerShell reads it as a quote). Pure.
 */
function releaseCreateOf(command, { powershell = false } = {}) {
  const line = String(command ?? '').trim();
  if (!/^gh[ \t]+release[ \t]+create(?=[ \t]|$)/.test(line)) return null;
  const notPlain = { why: 'only one plain `gh release create <tag> --verify-tag` counts, alone on its line or right after `cd <the main folder> &&`, with no option but --title, --notes, --notes-file, --latest, --prerelease, --draft and --repo, each once; notes with a backtick, a `$` or a quote in them belongs in a file, with --notes-file' };
  if (/(?![\n\t])\p{Cc}/u.test(line) || (powershell && /[\u2018-\u201f]/.test(line))) return notPlain;
  const text = line.replace(/[ \t]+2>&1$/, '');
  const one = powershell
    ? /(?:(--[a-z-]+=)?(?:"([^"$`]*)"|'([^']*)')|([\w./:+=\\-][\w./:@+=\\-]*))(?:[ \t]+|$)/y
    : /(?:(--[a-z-]+=)?(?:"([^"$`]*)"|'([^']*)')|([\w./:+=-][\w./:@+=-]*))(?:[ \t]+|$)/y;
  const words = [];
  while (one.lastIndex < text.length) {
    const m = one.exec(text);
    if (!m) return notPlain;
    const word = m[4] ?? m[2] ?? m[3];
    if (!word || word.endsWith('\\') || (powershell ? word.includes('"') : /\\["\\$`\n]/.test(m[2] ?? ''))) return notPlain;
    words.push(`${m[1] ?? ''}${word}`);
  }
  const got = {};
  const names = [];
  for (let i = 3; i < words.length; i += 1) {
    if (!words[i].startsWith('-')) {
      names.push(words[i]);
      continue;
    }
    const [, name, glued] = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(words[i]) ?? [];
    if (!name || Object.hasOwn(got, name) || !(RELEASE_VALUE.has(name) || RELEASE_BOOL.has(name))) return notPlain;
    got[name] = RELEASE_VALUE.has(name) ? (glued ?? words[(i += 1)]) : (glued ?? 'true');
    if (!got[name] || (RELEASE_BOOL.has(name) && !['true', 'false'].includes(got[name]))) return notPlain;
  }
  if (names.length > 1) return { why: 'it names a file to upload' };
  if (got['verify-tag'] !== 'true') return { why: 'it has no --verify-tag, so gh could make the tag itself' };
  if (names.length !== 1 || !/^\w[\w./+@-]*$/.test(names[0]) || got['notes-file'] === '-') return notPlain;
  return { tag: names[0], title: got.title ?? null, notes: got.notes ?? null, notesFile: got['notes-file'] ?? null, repo: got.repo ?? null, draft: got.draft === 'true' };
}

/**
 * The gh-write finding for the main session's reading, or null. releaseYes (RELEASE-YES-1): context.releaseYes, asked only
 * about a line that is one plain release of one tag (releaseCreateOf) and that the reading sees as one gh command too.
 * mainCd (context.mainCd): the reading of a cd into the main folder in front of it, as a tag push may have one.
 * mainOnly (PUSH-DOCS-1, owner 28.12): the main session itself may stop a CI run, `gh run cancel <number>` and no more.
 */
function ghWriteFinding(command, read, { mainOnly = false, releaseYes = null, mainCd = null, powershell = false } = {}) {
  const cd = releaseYes && mainCd && /&&[ \t]*gh[ \t]+release[ \t]+create[ \t]/.test(command) ? mainCd(command) : null;
  const release = releaseYes ? releaseCreateOf(cd?.rest ?? command, { powershell }) : null;
  const seenAs = read.commands.map((c) => c.word).join(' ');
  const yes = release?.tag && seenAs === (cd ? 'cd gh' : 'gh') ? releaseYes(release, cd?.folder ?? null) : { ok: false, why: release?.why ?? null };
  if (yes?.ok === true) return null;
  const why = yes?.why ? ` The owner's yes in the chat does not let it through as it stands: ${yes.why}.` : '';
  for (const c of read.commands) {
    if (c.word !== 'gh') continue;
    const args = c.t.slice(c.i0 + 1).map(String);
    if (ghMainRead(args)) continue;
    // Only as the whole line: a cd, GH_REPO or --repo can point gh at another repo, so those keep the question.
    if (mainOnly && /^gh[ \t]+run[ \t]+cancel[ \t]+\d+$/.test(command.trim())) continue;
    const sub = args.findIndex((x, k) => k > 0 && !x.startsWith('-') && !/^(-R|--repo)$/.test(args[k - 1]));
    const shown = ['gh', ...(args[0] === 'api' ? args.slice(0, 2) : args.slice(0, Math.min(sub >= 0 ? sub + 1 : 2, 5)))].join(' ');
    return {
      decision: 'ask', rule: 'gh-write', approval: true,
      reason: `Approval: \`${shown}\` is not a gh read, so it may write to GitHub with the owner's login (a post, an edit, a merge, a run or the token).${why} ${GH_ASK_TAIL}`,
    };
  }
  if (ghHidden(command, read))
    return {
      decision: 'ask', rule: 'gh-write', approval: true,
      reason:
        'Approval: the line runs gh in a way the guard cannot read (a variable, Start-Process, xargs, npx …), so it may ' +
        `write to GitHub with the owner's login.${why} ${GH_ASK_TAIL}`,
    };
  return null;
}

/**
 * Does the line run gh in a way the reading does not follow? Commit messages are left out of the count (withoutCommitText), and
 * `which gh` is a lookup.
 */
function ghHidden(command, read) {
  const words = (withoutCommitText(command).match(GH_WORD) || []).length;
  const seen = Math.max(0, ...(read.readings ?? [read.commands]).map((cs) => cs.filter((c) => c.word === 'gh').length));
  const lookups = read.commands.filter((c) => LOOKUP_WORDS.has(c.word)).length;
  if (words <= seen + lookups) return false;
  const runner = read.commands.some(
    (c) =>
      c.word !== 'gh' && c.word !== 'git' && !READ_WORDS.has(c.word) && !LOOKUP_WORDS.has(c.word) &&
      c.t.slice(c.i0 + 1).some((x) => SC.commandWord(x) === 'gh'),
  );
  return runner || !SC.fullyRead(command, read);
}

// The live issue (ISSUE-CHECK-2). A task that came from an issue is built from the text the owner saw before the yes. The issue can
// be changed by a stranger at any time after that, so its track never reads it. An allow-list: the gh groups that show no issue.
const GH_NO_ISSUE = new Set(['run', 'pr', 'repo', 'release', 'workflow', 'auth', 'version', 'help', '--version', '--help', '-h']);
const GH_NO_ISSUE_SEARCH = GH_READ.search.filter((x) => x !== 'issues');
/** May this gh command (its words after gh) show an issue? A flag before the group, or an unknown or empty group, counts as yes. */
const mayShowIssue = (args) => {
  if (!args.length) return false;
  const [group, sub] = [args[0], args[1]].map((x) => String(x ?? '').toLowerCase());
  return group === 'search' ? !GH_NO_ISSUE_SEARCH.includes(sub) : !GH_NO_ISSUE.has(group);
};

/**
 * Where the task of a track came from (lib/githubIssues.js originOf): the started tasks of this branch, or the one it is named
 * after. 'unknown' when there is no branch, no such task or no queue that can be read. file default: as taskIdsOnBranch.
 */
function taskOriginOn(branch, prefix, { file } = {}) {
  if (!branch) return 'unknown';
  try {
    const f = file ?? path.join(require('./queueConfig.js').dataFolder(), 'queue.json');
    const queue = require('./stateFile.js').parseJson(fs.readFileSync(f, 'utf8'));
    const mine = queue.tasks.filter((t) => ['running', 'review'].includes(t?.status) && (t.branch ? t.branch === branch : `${prefix}${t.id}` === branch));
    if (!mine.length) return 'unknown';
    const { originOf } = require('./githubIssues.js');
    const tasks = [...queue.tasks, ...require('./queueArchive.js').notInQueue(queue, path.dirname(f))];
    const plans = () => require('./stateFile.js').parseJson(fs.readFileSync(path.join(path.dirname(f), 'plans.json'), 'utf8'));
    const from = mine.map((t) => originOf(t, tasks, plans));
    return ['issue', 'unknown', 'plugin'].find((x) => from.includes(x)) ?? 'other';
  } catch {
    return 'unknown'; // error-ignored: the caller refuses then
  }
}

/** gh as a word of the line, also after a character GH_WORD does not know (`!gh` in a git alias). */
const GH_NAMED = /(?<![\w.-])gh(?:\.(?:exe|cmd|bat))?(?![\w./\\-])/i;
/** A word that is gh, or a command line in one word with gh as one of its commands (`watch "gh issue view 4"`). */
const GH_CARRIED = /(?:^|[;&|(!\n])\s*(?:[^\s"'`;&|]*[\\/])?gh(?:\.(?:exe|cmd|bat))?(?=$|\s)/i;
/** The queue commands that run the words they are given. What add --done and bisect --cmd are given is read as a command of its own. */
const QUEUE_RUNS_WORDS = new Set(['heavy', 'run']);
/** Does this program, which is not gh, get gh to run? One that only reads or looks up does not, nor git with a message or a search. */
function carriesGh(c) {
  if (c.word === 'gh' || READ_WORDS.has(c.word) || LOOKUP_WORDS.has(c.word)) return false;
  let words = c.t.slice(c.i0 + 1).map(String);
  if (c.word === 'git') {
    const sub = SC.gitInvocation(c.t, c.i0)?.sub;
    const at = words.indexOf(String(sub));
    // The options before the subcommand can set a program (`-c alias.x='!gh …'`), whatever the subcommand is.
    if (at >= 0 && (sub === 'commit' || READ_GIT.has(sub))) words = words.slice(0, at);
  }
  // A queue call only stores or shows its text (a question that names the refused command). The words before its arguments stay.
  const call = SC.queueCall(c.t, c.i0);
  if (call && !QUEUE_RUNS_WORDS.has(call.name)) words = words.slice(0, words.length - call.args.length);
  return words.some((x) => GH_CARRIED.test(x.replace(/^[\w.-]+=/, '')));
}
/**
 * Does the line name gh in a way that may run it unseen: a program carries it, or the line cannot be read in full? Nothing is
 * counted, so no other word of the line can make up for a hidden gh. A commit message is left out only in a line of git alone.
 */
function ghUnseen(command, read) {
  const commands = read.all ?? read.commands;
  if (commands.some(carriesGh)) return true;
  if (SC.fullyRead(command, read)) return false;
  const text = commands.every((c) => c.word === 'git' || c.word === 'cd') ? withoutCommitText(command) : String(command);
  return GH_NAMED.test(text) || GH_NAMED.test(text.replace(/[\\`^]\r?\n|['"`\\^]/g, ''));
}

/** The finding for a track whose task came from an issue, or whose origin cannot be read, and that may read an issue; else null. */
function liveIssueFinding(command, read, lost, context) {
  const args = [...read.commands.filter((c) => c.word === 'gh'), ...lost].map((c) => c.t.slice(c.i0 + 1).map(String));
  const shown = args.some(mayShowIssue);
  if (!shown && !ghUnseen(command, read)) return null;
  const prefix = context.branchPrefix ?? 'queue/';
  // Read after the line is: each read of the branch is a git call in the hook.
  if (!isTrackAgent(context.agentType) && !String(context.branch ?? '').startsWith(prefix)) return null;
  const from = (context.taskOrigin ?? (() => taskOriginOn(context.branch, prefix)))();
  if (from === 'other' || from === 'plugin') return null;
  const why = from === 'issue' ? 'This task came from an issue' : 'The guard cannot read if this task came from an issue';
  const unseen = shown ? '' : ' The guard cannot see what gh does in this line: write a gh command that shows no issue (`gh run view 1`) alone, word for word, and a commit message that names gh in a file (`git commit -F <file>`).';
  return { decision: 'deny', rule: 'live-issue', reason: withNext(`${why}, so its track does not read issues with gh: the task text is what the owner said yes to.${unseen} Ask instead.`, askNext(context)) };
}

/** The name in an npm package spec: "@scope/name@1.2" gives "@scope/name", "name@^1" gives "name". null = path/URL/git. */
function packageName(spec) {
  const s = String(spec || '');
  if (!s || /^(\.|\/|~|[A-Za-z]:[\\/])/.test(s) || /:/.test(s) || /\.(tgz|tar\.gz)$/.test(s)) return null;
  if (s.startsWith('@')) {
    const m = s.match(/^(@[^/@\s]+\/[^@\s]+)/);
    return m ? m[1] : null;
  }
  if (s.includes('/')) return null; // GitHub short form (user/repo)
  return s.split('@')[0] || null;
}

/** The packages npx fetches: -p/--package <pkg>, otherwise the first positional argument (the command). */
function npxPackages(args) {
  const out = [];
  let first = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      if (!first && args[i + 1]) first = args[i + 1];
      break;
    }
    if (a === '-p' || a === '--package') {
      if (args[i + 1]) out.push(args[i + 1]);
      i++;
    } else if (a.startsWith('--package=')) out.push(a.slice('--package='.length));
    else if (a.startsWith('-')) continue;
    else {
      first = a;
      break;
    }
  }
  // With -p the positional one is a bin name in the package, not a new package.
  if (out.length === 0 && first) out.push(first);
  return out;
}

/**
 * guards.agentPackages (tc1): npm package names a guarded agent may run with npx although the project does not have
 * them. Friction: none added, it only lifts the npx-unknown deny for the names the owner lists (default [], a weakened
 * guard when not empty). Only npm name characters pass ([a-z0-9@/._-], a scope only as "@scope/name", at most 214
 * characters); anything else is rejected, never matched, and doctor names it.
 * @param {unknown} list the configured value
 * @returns {{ names: string[], bad: unknown[] }}
 */
function agentPackagesOf(list) {
  if (list == null) return { names: [], bad: [] };
  if (!Array.isArray(list)) return { names: [], bad: [list] };
  const ok = (x) => typeof x === 'string' && x.length <= 214 && /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(x) && !/^[._]/.test(x);
  return { names: list.filter(ok), bad: list.filter((x) => !ok(x)) };
}

// ---- Where npx resolves a package (the hook's knownPackage; tc1 items 4, 6 and 7). I/O, so outside assess. ----

/**
 * The folders whose package.json and node_modules/.bin count for npx, seen from dir: dir and every folder up to and
 * including the git root (the first folder with .git). Real npx looks in node_modules/.bin of every parent, so a stub
 * package.json (plugin/scripts/orchestrator has {"type":"commonjs"}) or an npm workspace package must not hide the
 * root's tools (tc1 fix round 1, item 1). Outside any git repo: dir alone, never its parents (fix round 1, item 7).
 */
function projectDirs(dir) {
  const start = path.resolve(dir);
  const out = [];
  let d = start;
  for (let i = 0; i < 40; i++) {
    out.push(d);
    if (fs.existsSync(path.join(d, '.git'))) return out;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return [start];
}

/**
 * Is the npm package known where npx runs (tc1 item 4)? Some package.json in projectDirs(dir) lists it (all dependency
 * fields), or some node_modules/.bin there has it (npx then does not fetch). Read lazily, the first time it is asked.
 * Moved from hook-push-guard.mjs so it can be tested.
 */
function knownPackageIn(dir) {
  let names = null;
  let dirs = null;
  return (pkg) => {
    if (!names) {
      names = new Set();
      dirs = projectDirs(dir);
      for (const d of dirs) {
        try {
          const pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
          for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
            for (const n of Object.keys(pj[field] || {})) names.add(n);
        } catch {
          // no package.json in this folder (or a broken one): it adds nothing
        }
      }
    }
    if (names.has(pkg)) return true;
    return dirs.some((d) => {
      const bin = path.join(d, 'node_modules', '.bin', pkg);
      return [bin, `${bin}.cmd`].some((f) => fs.existsSync(f));
    });
  };
}

/** git -C dir rev-parse ... as trimmed lines, or null on any error (no repo, no git, a timeout). */
function gitLines(dir, args) {
  try {
    const out = require('node:child_process').execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
      windowsHide: true,
    });
    return out.split(/\r?\n/).filter((x) => x !== '');
  } catch {
    return null;
  }
}

/** The real path of the repository's common git dir for a folder (shared by all its worktrees), or null. */
function commonGitDir(dir) {
  const l = gitLines(dir, ['rev-parse', '--git-common-dir']);
  if (!l || l.length !== 1) return null;
  try {
    return fs.realpathSync.native(path.resolve(dir, l[0]));
  } catch {
    return null;
  }
}

/**
 * May a leading cd to target replace cwd for the package lookup (tc1 fix round 1, item 5)? Only when the target is in
 * the same repository as cwd (the same common git dir after realpath, so another worktree of the repo counts) and is
 * not in a git-ignored folder: an ignored or untracked-only place (a scratch folder) is where an agent can write a
 * package.json that names anything. Any git error: no (the cwd rule stays, fail closed).
 */
function sameRepoTarget(target, cwd) {
  const mine = commonGitDir(cwd);
  const theirs = mine ? commonGitDir(target) : null;
  const fold = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  if (!mine || !theirs || fold(mine) !== fold(theirs)) return false;
  const l = gitLines(target, ['rev-parse', '--show-toplevel', '--show-prefix']);
  if (!l || l.length < 1) return false;
  const prefix = l[1] ?? '';
  if (!prefix) return true; // the worktree's own top folder
  try {
    require('node:child_process').execFileSync('git', ['-C', l[0], 'check-ignore', '-q', '--', prefix], {
      stdio: 'ignore',
      timeout: 3000,
      windowsHide: true,
    });
    return false; // exit 0: ignored
  } catch (e) {
    return e?.status === 1; // exit 1: not ignored; anything else: fail closed
  }
}

// A leading literal cd: `cd <abs>`, `cd "<abs>"`, `Set-Location`/`sl`/`Push-Location`/`pushd`, then `&&` or `;`.
const LEADING_CD = /^\s*(?:cd|set-location|sl|push-location|pushd)\s+(?:"([^"]*)"|'([^']*)'|([^\s;&|"'`]+))\s*(?:&&|;)/i;
const CD_WORD = /(^|[\s;&|(])(cd|set-location|sl|push-location|pushd|popd|pop-location)(?=\s|;|&|$)/i;

/**
 * The folder npx runs in for this command (tc1 item 7): the target of a leading literal cd, else cwd. The hook's cwd is
 * the session's, but `cd <tc1> && npx eslint` resolves eslint in <tc1>. Fails closed to cwd: a path with a variable,
 * `~`, a glob, `$( )` or backticks, a relative path, a folder that does not exist, any further cd word in the line, or
 * a folder outside cwd's repository or git-ignored in it (sameRepoTarget, fix round 1 item 5). A Git Bash drive path
 * (/c/x) is read as C:/x on Windows. Known limit: an .npmrc in the folder can still point npx at another registry.
 */
function npxDir(command, cwd) {
  const m = LEADING_CD.exec(String(command ?? ''));
  if (!m) return cwd;
  if (CD_WORD.test(String(command).slice(m[0].length))) return cwd;
  return sameRepoFolder(m[1] ?? m[2] ?? m[3] ?? '', cwd) ?? cwd;
}

/** The real path of a literal absolute folder in cwd's repository (its worktrees included), or null: the rules of npxDir. */
function sameRepoFolder(folder, cwd) {
  let p = folder;
  if (!p || /[$~*?`[\]{}()]/.test(p)) return null;
  if (process.platform === 'win32' && /^\/[a-z]\//i.test(p)) p = `${p[1].toUpperCase()}:${p.slice(2)}`;
  if (!path.isAbsolute(p) || (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(p))) return null;
  try {
    if (!fs.statSync(p).isDirectory()) return null;
    // Junctions, symlinks and `..` resolved first, then only a folder of the same repo (fix round 1, item 5).
    const real = fs.realpathSync.native(p);
    return sameRepoTarget(real, cwd) ? real : null;
  } catch {
    return null; // error-ignored: not readable, so the folder does not count (fail closed)
  }
}

/**
 * FRICTION-CUT-1: npx's own `--prefix <folder>` (before the package; after it the words belong to the package). Gives
 * { folder, t }: the folder as written and the line's words without the option, so `npx --prefix X tool` is judged as
 * `npx tool`. null: another program, no --prefix or more than one.
 */
function npxPrefix(t, i0) {
  if (commandWord(t[i0]) !== 'npx') return null;
  let hit = null;
  let i = i0 + 1;
  for (; i < t.length && t[i].startsWith('-') && t[i] !== '--'; i++) {
    const inline = t[i].startsWith('--prefix=');
    if (inline || t[i] === '--prefix') {
      if (hit || (!inline && t[i + 1] === undefined)) return null;
      const n = inline ? 1 : 2;
      hit = { folder: (inline ? t[i].slice('--prefix='.length) : t[i + 1]).replace(/^(['"])(.*)\1$/, '$2'), t: [...t.slice(0, i), ...t.slice(i + n)] };
      i += n - 1;
    } else if (t[i] === '-p' || t[i] === '--package') i++;
    else if (/^(?:--prefi|-C)/.test(t[i])) return null; // npm's other names of --prefix: which folder counts is not read here
  }
  return i < t.length ? hit : null; // no package after it: judged as before
}

/**
 * Does this npx-like call fetch from a registry or npm config the agent picks (tc1 fix round 1, item 6)? A known name
 * then still comes from anywhere: `--registry`, `--userconfig`, `--globalconfig`, `--@scope:registry` on npx / npm
 * exec / pnpm dlx, or an `npm_config_*` variable set in front of it or anywhere in the line ($env: in PowerShell).
 * Known limit: an .npmrc in the folder or the user's home is not read here.
 */
function registryOverride(t, i0, command) {
  const word = commandWord(t[i0]);
  const rest = t.slice(i0 + 1).map((x) => String(x));
  let exec = ['npx', 'bunx', 'pnpx'].includes(word);
  if (['npm', 'pnpm', 'yarn'].includes(word)) {
    const p = pmSubcommand(rest);
    exec = p.unplaced || ['exec', 'x', 'dlx'].includes(String(p.sub));
  }
  if (!exec) return false;
  // Fix round 2 item 2: npm expands an unambiguous prefix (`--reg` is --registry) and takes it before the subcommand
  // too, pnpm reads --config.<key>, yarn and bun read their own variables. Known limit: an .npmrc (or .yarnrc.yml,
  // bunfig.toml) is not read.
  if (t.slice(0, i0).some((x) => REGISTRY_ENV.test(String(x).replace(/^['"]/, '')))) return true;
  if (rest.some(registryFlag)) return true;
  return /(^|[\s;&|$:])(npm_config_\w*|yarn_\w*registry\w*|bun_config_registry)\s*=/i.test(String(command));
}

/** An environment assignment that changes where npm, yarn or bun fetch from. */
const REGISTRY_ENV = /^(npm_config_\w*|yarn_\w*registry\w*|bun_config_registry)=/i;

/** --registry, --userconfig, --globalconfig or an unambiguous prefix (3+ letters), --@scope:registry, pnpm --config.*registry*. */
function registryFlag(x) {
  const m = /^--([^=\s]+)/.exec(String(x));
  if (!m) return false;
  const name = m[1].toLowerCase();
  if (/^@[^:]+:registry$/.test(name)) return true;
  if (name.startsWith('config.')) return name.includes('registry');
  return name.length >= 3 && ['registry', 'userconfig', 'globalconfig'].some((full) => full.startsWith(name));
}

/** Subcommands of npm, pnpm and yarn, to place the subcommand after option values (fix round 2, item 1). */
const PM_SUBCOMMANDS = new Set([
  'install', 'i', 'in', 'isntall', 'add', 'a', 'ci', 'clean-install', 'install-clean', 'update', 'up', 'upgrade',
  'rebuild', 'rb', 'uninstall', 'remove', 'rm', 'r', 'un', 'unlink', 'prune', 'dedupe', 'ddp', 'link', 'ln', 'import',
  'exec', 'x', 'dlx', 'run', 'run-script', 'rum', 'urn', 'test', 't', 'tst', 'start', 'stop', 'restart', 'ls', 'list',
  'll', 'la', 'view', 'v', 'info', 'show', 'outdated', 'audit', 'help', 'config', 'c', 'get', 'set', 'version', 'pack',
  'publish', 'init', 'create', 'why', 'explain', 'root', 'bin', 'prefix', 'cache', 'doctor', 'whoami', 'login',
  'logout', 'search', 'fund', 'pkg', 'query', 'sbom', 'workspace', 'workspaces', 'recursive', 'node', 'licenses',
]);

/**
 * The subcommand of an npm/pnpm/yarn line. Without a leading option it is the first word, as before. After options
 * (`npm --prefix C:/x exec pkg`) a value can stand where the subcommand was looked for, so the first known subcommand
 * is taken; when none can be placed the line is `unplaced` and the caller fails closed (fix round 2, item 1).
 * @returns {{ sub: string|undefined, after: string[], unplaced: boolean }}
 */
function pmSubcommand(rest) {
  const k = rest.findIndex((x) => !String(x).startsWith('-'));
  if (k < 0) return { sub: undefined, after: [], unplaced: false };
  let i = k;
  if (k > 0 && !PM_SUBCOMMANDS.has(String(rest[k]))) {
    i = rest.findIndex((x, j) => j > k && PM_SUBCOMMANDS.has(String(x)));
    if (i < 0) return { sub: undefined, after: [], unplaced: true };
  }
  return { sub: String(rest[i]), after: rest.slice(i + 1), unplaced: false };
}
/** The spec reported when the subcommand cannot be placed (packageName gives null for it: nothing is logged). */
const UNPLACED = 'unplaced: an option before the subcommand';

/** The packages an npm install/npx command will fetch that are not known (extra: guards.agentPackages names). */
function unknownPackages(t, i0, knownPackage, extra = []) {
  const word = commandWord(t[i0]);
  const rest = t.slice(i0 + 1);
  const specs = [];
  if (word === 'npm' || word === 'pnpm' || word === 'yarn') {
    const p = pmSubcommand(rest);
    if (p.unplaced) return [UNPLACED];
    const { sub, after } = p;
    if (['install', 'i', 'add', 'in', 'isntall'].includes(sub)) {
      for (const x of after) if (!x.startsWith('-')) specs.push(x);
    } else if (sub === 'exec' || sub === 'dlx' || (word === 'pnpm' && sub === 'x')) {
      specs.push(...npxPackages(after));
    } else return [];
  } else if (word === 'npx' || word === 'bunx' || word === 'pnpx') {
    specs.push(...npxPackages(rest));
  } else return [];
  const own = typeof knownPackage === 'function' ? knownPackage : () => false;
  const allowed = new Set(extra);
  const known = (name) => allowed.has(name) || own(name);
  return specs.filter((x) => {
    const name = packageName(x);
    return !name || !known(name);
  });
}

/** npm, pnpm, yarn and bun subcommands that write node_modules (install, remove, rebuild, relink). */
const NODE_MODULES_WRITERS = new Set([
  'install', 'i', 'in', 'isntall', 'add', 'a', 'ci', 'clean-install', 'install-clean', 'update', 'up', 'upgrade',
  'rebuild', 'rb', 'uninstall', 'remove', 'rm', 'r', 'un', 'unlink', 'prune', 'dedupe', 'ddp', 'link', 'ln', 'import',
]);
const NODE_MODULES_REASON =
  'node_modules in a worktree is a link into the main tree, so this changes the main tree and every other track. ' +
  'Change package.json and say in the report that the orchestrator must install; queue agents never install.';
/** Programs that delete files. */
const REMOVERS = new Set(['rm', 'rmdir', 'remove-item', 'ri', 'del', 'erase', 'rd', 'unlink']);
const inNodeModules = (x) => /(^|[\\/])node_modules([\\/]|$)/i.test(String(x).replace(/^['"]|['"]$/g, ''));

/** Does this simple command write through the node_modules link? (yarn with no subcommand installs.) */
function writesNodeModules(t, i0) {
  const word = commandWord(t[i0]);
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(word)) {
    // pmSubcommand skips an option's value (`npm --prefix . ci` read "." as the subcommand and passed; audit 11.12). A
    // subcommand it cannot place is read as a write (fail closed).
    const p = pmSubcommand(t.slice(i0 + 1));
    if (p.unplaced) return true;
    if (p.sub == null) return word === 'yarn';
    return NODE_MODULES_WRITERS.has(String(p.sub).toLowerCase());
  }
  if (REMOVERS.has(word)) {
    const args = t.slice(i0 + 1);
    if (unlinksOnly(word, args)) return false;
    return args.some((x) => !x.startsWith('-') && inNodeModules(x));
  }
  return false;
}

/**
 * `rmdir node_modules` / `rd node_modules` without /s, -r or -p removes only the link itself, never what it points to:
 * the one safe way to drop the worktree's link before `git worktree remove` (owner 11.12, DUP-1 and SLEEPS-1 were
 * stopped here). Every target must be the link (a path ending in node_modules), not something under it.
 */
function unlinksOnly(word, args) {
  if (word !== 'rmdir' && word !== 'rd') return false;
  const plain = (x) => String(x).replace(/^['"]|['"]$/g, '');
  if (args.some((x) => /^(\/s|-r|-p|--parents|--recursive)$/i.test(plain(x)) || /^-[a-z]*[rp]/i.test(plain(x)))) return false;
  const targets = args.filter((x) => !/^(-|\/[a-z]$)/i.test(plain(x)));
  return targets.length > 0 && targets.every((x) => /(^|[\\/])node_modules[\\/]?$/i.test(plain(x)));
}

/**
 * GUARD-APOSTROPHE-1: does bash run this line (SC.commandList opts.bash)? Only when Claude Code's hook says the tool is Bash.
 * The Antigravity and Codex hosts load the hook as a library and call every shell line Bash, with the shell not known, so
 * there (and with an unknown or missing tool) every reading stays.
 */
const bashTool = (context) => context.tool === 'Bash' && globalThis.RAVENSEAT_HOOK_LIBRARY !== true;

/** Words that suggest a network call, for a line the reading could not see all of. */
const NETWORK_SHAPED = /curl|wget|invoke-(webrequest|restmethod)|\biwr\b|\birm\b|\bgh(\.exe)?\s|https?:\/\//i;

/**
 * Assess the network guard for one command (called only for guarded agents, isGuardedAgent). Returns a list of findings.
 * Reads the line with SC.commandList, the same reading the push guard uses, so runners (`wsl`, `timeout`), eval, `$( )`
 * and nested shells are followed here too. Also stops writes through the node_modules link.
 */
function assessNetwork(command, context) {
  const findings = [];
  const read = SC.commandList(command, 0, { bash: bashTool(context) });
  if (read.unsure.length && NETWORK_SHAPED.test(command))
    findings.push({
      decision: 'deny', rule: 'network-unread',
      reason: `The guard cannot read this command (${read.unsure.join('; ')}) and it looks like a network call. ${NETWORK_REASON}`,
    });
  for (const c of read.commands) {
    const { t, i0, word } = c;
    if (NETWORK_COMMANDS.has(word)) {
      findings.push({ decision: 'deny', rule: 'network-call', reason: `\`${t[i0]}\`: ${NETWORK_REASON}` });
      continue;
    }
    if (word === 'gh') {
      const g = ghFinding(t, i0);
      if (g) findings.push(g);
      continue;
    }
    if (c.opaque) {
      // A pipe into a shell or eval, and an encoded PowerShell command, run text the guard cannot see.
      if (/pipe into a shell|encoded PowerShell|reads the pipe/.test(c.opaque))
        findings.push({ decision: 'deny', rule: 'network-code', reason: `It runs text as code (${c.opaque}). ${NETWORK_REASON}` });
      // A variable as the command word with an address after it: the program is not known, the address is.
      else if (/^[$@]/.test(t[i0]) && t.slice(i0 + 1).some((x) => /^['"]?[a-z][a-z0-9+.-]*:\/\//i.test(x)))
        findings.push({ decision: 'deny', rule: 'network-variable', reason: `${c.opaque}, with an address after it. ${NETWORK_REASON}` });
      // pg3 fix round 1 (H3): the parts pg3 made opaque (a heredoc, here-string or pipe into an interpreter, a script
      // file) still have their command word and arguments: the package checks below run on them as before.
      if (!/runs its (text|input) as code|runs the script file|runs a script file/.test(c.opaque)) continue;
    }
    if (writesNodeModules(t, i0)) {
      findings.push({ decision: 'deny', rule: 'node-modules', reason: `\`${t.slice(i0, i0 + 2).join(' ')}\`: ${NODE_MODULES_REASON}` });
      continue;
    }
    if (registryOverride(t, i0, command)) {
      findings.push({
        decision: 'deny', rule: 'npx-registry',
        reason: `\`${t[i0]}\` with another registry or npm config (--registry, --userconfig, npm_config_*) fetches a ` +
          `package from a source the agent picks, also for a known name. ${NETWORK_REASON}`,
      });
      continue;
    }
    const extra = agentPackagesOf(context.agentPackages).names;
    let unknown = unknownPackages(t, i0, context.knownPackage, extra);
    const prefix = unknown.length > 0 ? npxPrefix(t, i0) : null;
    const folder = prefix && sameRepoFolder(prefix.folder, context.cwd || process.cwd());
    if (folder) unknown = unknownPackages(prefix.t, i0, knownPackageIn(folder), extra);
    if (unknown.length > 0) {
      // deny under guards.agentNetwork deny (tc1, owner 05.12; it was a question before); assess turns it into a
      // question under ask and drops it under off, like every other network finding.
      // package: the first unknown npm name, for the guard log's request counter (tc1 item 5; guardLog.row checks it).
      const pkg = unknown.map(packageName).find(Boolean);
      findings.push({
        ...(pkg ? { package: pkg } : {}),
        decision: 'deny', rule: 'npx-unknown',
        reason: `\`${t[i0]}\` fetches a package that is not in package.json (${unknown.join(', ')}). ${NPX_UNKNOWN_REASON}`,
      });
    }
  }
  return findings;
}

// ---- Push and queue CLI rules for the queue's agents (H1, H2) -------------------------------------------------------

/**
 * The program-valued key (lib/gitExecSurface.js isExecKey) a `git config` call changes, or null. Reading forms
 * (--get, --get-all, --get-regexp, --get-urlmatch, -l, --list, `get`, `list`) change nothing; any other form that names
 * such a key (set, --add, --replace-all, --unset, `set`, `unset`) counts (review 2026-11-11, S5).
 * @param {string[]} args the arguments after `config`
 */
function configSetsExecKey(args) {
  const { isExecKey } = require('./gitExecSurface.js');
  const a = args.map((x) => String(x));
  const first = a.find((x) => !x.startsWith('-')) ?? '';
  if (a.some((x) => /^(--get(-all|-regexp|-urlmatch)?|-l|--list)$/i.test(x)) || /^(get|list)$/i.test(first)) return null;
  return a.find((x) => !x.startsWith('-') && x.includes('.') && isExecKey(x.split('=')[0])) ?? null;
}

const AGENT_PUSH_REASON =
  'Queue agents never push (any remote, branch, refspec or form): the orchestrator merges your branch and pushes the ' +
  'base in batches. Commit on your own branch and deliver.';

/** A plain word: a setting key, a sub-word, a name. Never a backslash, `$`, a quote, a backtick or a brace. */
const PLAIN = /^[A-Za-z0-9._-]+$/;
/** A plain path (forward slashes, a drive colon); a backslash path is not read as plain. */
const PLAIN_PATH = /^[A-Za-z0-9._/:-]+$/;
/**
 * fr678 fix round 1: are these the arguments of a read-only form? Each must be a known flag, a known flag with a value
 * that passes its test, or a plain word; `words` judges the plain words. Anything else (an unknown flag, an escaped or
 * built word) is no read-only form: fail closed.
 * @param {string[]} args @param {{ flags?: string[], valued?: Record<string, RegExp>, words?: (w: string[]) => boolean }} spec
 */
function readOnlyArgs(args, { flags = [], valued = {}, words = (w) => w.length === 0 }) {
  const plain = [];
  for (let i = 0; i < args.length; i++) {
    const x = String(args[i]);
    if (flags.includes(x)) continue;
    if (Object.hasOwn(valued, x)) {
      const v = args[++i];
      if (v == null || !valued[x].test(String(v))) return false;
      continue;
    }
    if (!PLAIN.test(x) || x.startsWith('-')) return false;
    plain.push(x);
  }
  return words(plain);
}

/**
 * The queue commands a queue agent may run (an allow-list; everything else is denied for them). What tracks and the
 * review and helper agents legitimately need (agents/*.md, docs/mission-template.md): the setup and the gates, the
 * read-only views, and the few writes that report upwards (a finding, an owner question, a blocker, deliver). A list
 * value limits the command to those sub-words (`ravenseat plan show|get|cleanup`). `add` has its own rule (agentAddReason).
 */
const AGENT_QUEUE_COMMANDS = Object.freeze({
  'prepare-track': true,
  gates: true,
  // A heavy test run through the machine queue (cli/heavy.mjs, roadmap 0s V10). The command after `--` is read by every
  // guard as if it ran bare (lib/shellCommands.js innerCommand), so the wrapper allows nothing the command alone is not.
  heavy: true,
  // AUD-B1-1: agents/track.md tells tracks to run their targeted tests with `test <id> <files>`. It runs only the
  // configured tests.runFiles line, only on files that exist inside the task's worktree (cli/testRun.mjs checkFiles:
  // plain names, no `..`, no leading `-`), through the heavy slot; it writes no queue state. So it allows less than heavy.
  test: true,
  // Bare `ravenseat` and `ravenseat help`: the help (agentQueueReason reads `help` as this key; unlisted in the
  // mission text, whose size has a budget: ownInstructionBudget.test.ts).
  '': true,
  show: true,
  info: true,
  blockers: true,
  finding: true,
  'draft-result': true,
  question: true,
  block: true,
  deliver: true,
  // PC-1b: `plan cleanup [--json]` only reads (cli/plans.mjs planCleanup: git log on the base branch and the plan check).
  plan: ['show', 'get', 'cleanup', 'inbox'],
  // The project catalog (lib/catalog.js): read it and search it (find, lib/catalogIndex.js) before writing a helper or
  // picking a library; init, accept and index are the owner's.
  catalog: ['show', 'check', 'find'],
  // FR-7 (05.12): agents were denied `settings`, `settings --json`, `stats comms` and `setup --dry`, which only read (a
  // researcher reading the settings is normal). A function value allows only the read-only form of the command, judged
  // from the words the CLI itself reads: cli/settings.mjs writes only on `set` (reset and unset are denied too, so a
  // later writing sub-word stays closed), cli/doctor.mjs writes only with --fix, cli/cost.mjs cmdStats only reads (a
  // transcript and the time log) and setup.mjs writes nothing with --dry. No setting: the list is strictly read-only, so
  // it gives an agent nothing it could not read with cat, and it stops nothing.
  // fr678 fix round 1 (review H1, M1): an ALLOW-list of arguments (readOnlyArgs), not a list of the writing words: a
  // word the shell reads differently from the guard (`s\et`, `$'set'`, `${X:-set}`, `--fi\x`) is no known argument.
  settings: (args) =>
    readOnlyArgs(args, {
      flags: ['--json', '--advanced', '--all', '--changed'],
      words: (w) => w.length === 0 || (w.length === 1 && !/^(set|reset|unset)$/i.test(w[0])),
    }),
  stats: (args) =>
    readOnlyArgs(args, { flags: ['--json'], valued: { '--days': /^\d{1,4}$/, '--transcript': PLAIN_PATH }, words: (w) => w.length <= 1 && w.every((x) => ['comms', 'prompts', 'rounds'].includes(x)) }),
  // FRICTION-CUT-1: the views that write nothing (read in cli/, 2026-12-28). Left out because they save something: decide
  // and since (the list ids an answer refers to), inspection (adds proposals), review-item, cost measure, helpers (turns a
  // changed helper off), and capacity, guards and wiring with a writing word or flag.
  status: (args) => readOnlyArgs(args, { flags: ['--json', '--runs', '--gates', '--agents', '--all', '--bar'] }),
  state: (args) => readOnlyArgs(args, { flags: ['--json'], words: () => true }),
  explain: (args) => readOnlyArgs(args, { flags: ['--json'], words: (w) => w.length <= 1 }),
  resolutions: (args) => readOnlyArgs(args, { flags: ['--json', '--unlogged', '--all'], words: () => true }),
  forecast: (args) => readOnlyArgs(args, { flags: ['--json'], valued: { '--days': /^\d{1,3}$/, '--project': PLAIN } }),
  calibrate: (args) => readOnlyArgs(args, { flags: ['--json'], valued: { '--days': /^\d{1,3}$/, '--min': /^\d{1,4}$/ } }),
  schedule: (args) => readOnlyArgs(args, { flags: ['--json'], valued: { '--next': /^\d{1,3}$/ } }),
  capacity: (args) => readOnlyArgs(args, { flags: ['--json'] }),
  cost: (args) =>
    readOnlyArgs(args, {
      flags: ['--json', '--context', '--polls', '--reads', '--by-model'],
      valued: { '--since': PLAIN_PATH, '--max': /^\d{1,4}$/, '--limit': /^\d{1,4}$/, '--split': PLAIN, '--session': PLAIN },
    }),
  guards: (args) => readOnlyArgs(args, { flags: ['--json'] }),
  wiring: (args) => readOnlyArgs(args, { flags: ['--json'], words: (w) => w.length <= 1 }),
  'context-measure': (args) => readOnlyArgs(args, { flags: ['--json'], valued: { '--from': PLAIN_PATH, '--to': PLAIN_PATH, '--days': /^\d{1,3}$/ } }),
  doctor: (args) => readOnlyArgs(args, { flags: ['--json', '--all'] }),
  // AUD-B3-6 (log review 17.12, point 6: 3 refusals): `projects` only prints the project overview (cli/projects.mjs
  // cmdProjects reads queue.json and takes no argument).
  projects: (args) => readOnlyArgs(args, {}),
  // HOOK-SAFE-TRIM-1: `follow` (no args) and `follow show <id>` only read follow.json (cli/orchestrator.mjs).
  follow: (args) => readOnlyArgs(args, { words: (w) => w.length === 0 || (w[0] === 'show' && w.length === 2) }),
  // CLI-FRICTION-2: --client shows the plan for one client. With --dry neither client setup installs or undoes anything, and
  // --apply and --undo are not on this list anyway. The antigravity plan still rebuilds its package in the data folder
  // (<data>/antigravity/build), which nothing loads from there and --apply builds again; nothing is installed.
  setup: (args) =>
    args.includes('--dry') &&
    readOnlyArgs(args, {
      flags: ['--dry', '--update', '--overwrite', '--claude-md', '--settings', '--ci', '--record'],
      valued: { '--target': PLAIN_PATH, '--data-folder': PLAIN_PATH, '--root': PLAIN_PATH, '--client': /^(?:antigravity|codex)$/ },
      words: (w) => w.every((x) => x === 'local'),
    }),
});
/** For the reasons: the allowed commands as text. */
const AGENT_QUEUE_LIST = 'prepare-track, gates, show, info, help, <command> --help, blockers, finding, draft-result, question, block, deliver, plan show|get|cleanup|inbox, catalog show|check|find, settings [--json] (no set), stats, status, state, explain, resolutions, forecast, calibrate, schedule, capacity, cost, guards, wiring <id> and context-measure (as views only), doctor (no --fix), projects, follow [show <id>], setup --dry [--client antigravity|codex], heavy -- <command>, test <id> <files>, add (on its own, from your own track branch, with no cd), edit <your id> --add-files a,b';

/**
 * GUARD-MSG-1 (acceptance 1): a queue-command, unread-queue or unread-command deny ends with one line `Next: <step>`, the
 * allowed one-line form, so the agent does not try the same denied line again (the repeated denials in times.jsonl).
 */
const withNext = (reason, step) => `${reason}\nNext: ${step}`;
/** The track's own task id from its branch, for a Next: line; a placeholder off a track branch. */
function ownIdOf(where = {}) {
  const b = String(where.branch ?? '');
  const p = String(where.branchPrefix ?? 'queue/');
  return p && b.startsWith(p) && b.length > p.length ? b.slice(p.length) : '<your id>';
}
/** The one-line question form a Next: line names when only the owner can do it. */
const askNext = (where) =>
  `\`${NAMES.CLI_NAME} question ${ownIdOf(where)} --text "<what you need>" --category <key> --recommendation "<your pick>" --choice "<first>" --choice "<second>"\`, or put it in track-result.md.`;

/**
 * The deny reason for a queue agent's ravenseat add, or null. It is only allowed from the agent's own track branch, because
 * there the CLI makes it a proposal and sets added_by from the branch (cli/tasks.mjs). Anywhere else the CLI would take it
 * for the orchestrator's, and the task would be ready to start with no owner having seen it. So: never --approved, a queue
 * branch where the command runs, and nothing in the line that moves it somewhere else.
 */
function agentAddReason(call, { branch, branchPrefix, moved }) {
  const plainAdd = `\`${NAMES.CLI_NAME} add --file <your scratchpad folder>/task.json\` on its own line, from your worktree (no --approved, no cd, no QUEUE_ variable).`;
  if (call.args.some((x) => x === '--approved' || x.startsWith('--approved=')))
    return withNext('`ravenseat add --approved` is for the orchestrator and the owner. Without it your task becomes a proposal the owner approves.', plainAdd);
  if (moved)
    return withNext('`ravenseat add` must run in your worktree as it is, with no cd or QUEUE_ variable in the same command: that is how the queue knows which track added it. Run it on its own.', plainAdd);
  if (!branch || !branchPrefix || !branch.startsWith(branchPrefix) || branch === branchPrefix)
    return withNext(
      `\`ravenseat add\` is only for a track, from its own branch (${branchPrefix ?? 'the queue prefix'}<id>). Elsewhere put it in your report or use ravenseat finding.`,
      `\`${NAMES.CLI_NAME} finding "<title>" --detail "<what and why>"\`, or put it in your report.`,
    );
  return null;
}

/**
 * The task ids on a track branch, read from the queue file (RV-OF1): the tasks whose `branch` field is this branch and
 * that are started (running or review: a proposal or a waiting task can carry a branch field its author set, review M1). `file` default: queue.json in the data folder (lib/queueConfig.js dataFolder). A
 * missing or broken file, or no branch, gives none (the branch name's own id still counts in trackAddFilesReason).
 * @param {string|null|undefined} branch
 * @param {{ file?: string }} [o]
 * @returns {string[]}
 */
function taskIdsOnBranch(branch, { file } = {}) {
  if (!branch) return [];
  try {
    const f = file ?? path.join(require('./queueConfig.js').dataFolder(), 'queue.json');
    const tasks = JSON.parse(fs.readFileSync(f, 'utf8'))?.tasks;
    if (!Array.isArray(tasks)) return [];
    return tasks
      .filter((t) => t && typeof t.id === 'string' && t.branch === branch && ['running', 'review'].includes(t.status))
      .map((t) => t.id);
  } catch {
    return [];
  }
}

/**
 * The deny reason for a queue agent's `ravenseat edit … --add-files …`, or null (allowed). Allowed only in the track
 * form (lib/ownedFilesAdd.js trackAddFilesArgs: `edit <id> --add-files a,b`, plain files, no folder, no --by), from a
 * track branch with no cd or QUEUE_ variable in the line (agentAddReason), and for one of the track's own task ids
 * (lib/ownedFilesAdd.js ownTaskIds): the id in the branch name, or a task whose `branch` is this branch (RV-OF1: a batch
 * or adopted branch carries several tasks). where.trackTaskIds: () => string[] (the hook's queue read; default
 * taskIdsOnBranch). A failed read never widens: only the branch name's id counts. Each refusal says what to do.
 */
function trackAddFilesReason(call, where = {}) {
  const OFA = require('./ownedFilesAdd.js');
  const cli = NAMES.CLI_NAME;
  const form = `${cli} edit <your id> --add-files a,b`;
  const ownForm = `\`${cli} edit ${ownIdOf(where)} --add-files <repo/relative/file.js>,<another/file.ts>\` on its own line, from your worktree.`;
  if (!OFA.trackAddFilesArgs(call.args))
    return withNext(
      `\`${cli} edit ${call.args.join(' ')}\`: a track adds files only in the form \`${form}\`: the id first, then one comma ` +
      'list of repo-relative files with plain characters (no space, no folder, no glob, no .., no --by or other flag). ' +
      'A folder, a guard or config file or a file of another task is the owner\'s: ask with ravenseat question.',
      ownForm,
    );
  if (agentAddReason(call, where))
    return withNext(
      `\`${cli} edit ${call.args[0]} --add-files\` runs only from your own track worktree (a ${where.branchPrefix ?? 'queue/'}<id> branch), ` +
      'on its own, with no cd or QUEUE_ variable in the same command. Elsewhere put the files in your report.',
      ownForm,
    );
  // The branch name's own id needs no queue read.
  if (OFA.ownTaskIds(where.branch, [], where.branchPrefix).includes(call.args[0])) return null;
  let fromQueue = [];
  try {
    const got = typeof where.trackTaskIds === 'function' ? where.trackTaskIds() : taskIdsOnBranch(where.branch);
    fromQueue = Array.isArray(got) ? got.filter((x) => typeof x === 'string') : [];
  } catch {
    fromQueue = [];
  }
  const own = OFA.ownTaskIds(
    where.branch,
    fromQueue.map((id) => ({ id, branch: where.branch })),
    where.branchPrefix,
  );
  if (own.includes(call.args[0])) return null;
  return withNext(
    `\`${cli} edit ${call.args[0]} --add-files\`: ${call.args[0]} is not this track's task (branch ${where.branch}; its tasks: ` +
    `${own.join(', ') || 'none'}). A track adds files only to its own task; put what ${call.args[0]} needs in your report.`,
    own.length
      ? `\`${cli} edit ${own[0]} --add-files ${call.args.slice(1).filter((x) => !x.startsWith('--add-files')).join(' ') || '<files>'}\` on its own line.`
      : `put the files ${call.args[0]} needs in track-result.md.`,
  );
}

// ---- FR-86: an orchestrator script under another name or place ----
// The queue-command rule finds the orchestrator's scripts by NAME (lib/shellCommands.js queueCall), so a track ran a
// renamed copy of make-mission and got past it. For a queue agent's script run the name finds nothing for, the guard
// reads the script:
//   - the place is decided on the FOLDER, so a file directly in an orchestrator folder is refused even before it
//     exists (this plugin's folder, or any scripts/orchestrator/ folder, such as a worktree's; hook-*.mjs excepted);
//   - preload options (-r, --require, --import, --loader) are scripts too, and the values of other options are skipped;
//   - the content markers: a header that names an orchestrator script (`// =====` then `// make-mission.mjs: …`, the
//     form every script has), or an import (relative or absolute) that resolves into an orchestrator folder.
// Narrow on purpose (owner, fix round 1: little friction, rollback is one click): agents write and run their own
// scripts all the time, so a script that is none of the above is never refused, and relaxed mode stays relaxed.

/** The orchestrator's script folder (the folder above lib/). */
const ORCH_DIR = path.resolve(__dirname, '..');
const SCRIPT_HEADER = /^\/\/ =+\r?\n\/\/ ([A-Za-z0-9_-]+)\.mjs:/m;
/** Import and require specifiers: `from '…'`, `import '…'`, `import('…')`, `require('…')`. */
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\r\n]+)\1/g;
/** How much of a script is read for the marker (headers and imports are at the top). */
const SCRIPT_READ_BYTES = 64 * 1024;
/** node options whose value is a script it loads (a preload). */
const PRELOAD_OPTS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']);
/** node options that take a separate value that is not a script (skipped when picking the script). */
const VALUE_OPTS = new Set([
  '-C', '--conditions', '--input-type', '--env-file', '--title', '--watch-path', '--redirect-warnings', '--report-dir',
  '--diagnostic-dir', '--disable-warning', '--inspect-port', '--cpu-prof-dir', '--heap-prof-dir', '--openssl-config',
]);
/** node options whose value is inline code: no script file follows. */
const CODE_OPTS = new Set(['-e', '--eval', '-p', '--print']);

/**
 * The script files a command runs: node/bun/deno's preloads and script word (not `node --check`), or the command word
 * itself when it is a script file.
 */
function scriptFilesOf(t, i0) {
  const w = SC.commandWord(t[i0]);
  if (!['node', 'bun', 'deno'].includes(w)) return /\.(?:mjs|cjs|js)$/i.test(String(t[i0] ?? '')) ? [t[i0]] : [];
  const out = [];
  for (let j = i0 + 1; j < t.length; j++) {
    const x = String(t[j]);
    if (x === 'run') continue;
    if (!x.startsWith('-')) {
      out.push(x);
      break;
    }
    if (w === 'node' && (x === '--check' || x === '-c')) return [];
    const eq = x.indexOf('=');
    const name = eq > 0 ? x.slice(0, eq) : x;
    if (CODE_OPTS.has(name)) break;
    if (PRELOAD_OPTS.has(name)) {
      if (eq > 0) out.push(x.slice(eq + 1));
      else if (j + 1 < t.length) out.push(t[++j]);
    } else if (VALUE_OPTS.has(name) && eq < 0) j++;
  }
  return out;
}

/** Is the folder (any slashes) an orchestrator folder: this plugin's, or any scripts/orchestrator/ (not lib/ below it)? */
function inOrchestrator(p) {
  const s = String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return s === ORCH_DIR.replace(/\\/g, '/').toLowerCase() || /(^|\/)scripts\/orchestrator$/.test(s);
}

/** The folder of a path after realpath where it exists (a junction or link into the folder counts), else as written. */
function realFolder(abs) {
  try {
    return fs.realpathSync.native(path.dirname(abs));
  } catch {
    return path.dirname(abs);
  }
}

/** The first SCRIPT_READ_BYTES of a file, or null when it cannot be read. */
function readHead(abs) {
  try {
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(SCRIPT_READ_BYTES);
      return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, SCRIPT_READ_BYTES, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** The import of the text that resolves into an orchestrator folder (relative to `dir`), or null. */
function orchestratorImport(text, dir) {
  IMPORT_SPEC.lastIndex = 0;
  let m;
  while ((m = IMPORT_SPEC.exec(text))) {
    let spec = m[2];
    if (/^file:\/\//i.test(spec)) {
      try {
        spec = require('node:url').fileURLToPath(spec);
      } catch {
        continue;
      }
    }
    const local = drivePath(spec);
    if (!spec.startsWith('.') && !path.isAbsolute(local)) continue; // a package name
    const target = path.resolve(dir, local);
    if (inOrchestrator(path.dirname(target)) && !/^hook-/i.test(path.basename(target))) return spec;
  }
  return null;
}

/** A Git Bash drive path (`/c/x`) as Windows reads it. */
const drivePath = (p) => {
  const m = process.platform === 'win32' ? /^\/([A-Za-z])(\/.*)?$/.exec(p) : null;
  return m ? `${m[1]}:${m[2] ?? '/'}` : p;
};

/** One script file of the command: a hit { file, script, why } or null. */
function scriptFileCopy(word, cwd) {
  const file = String(word).replace(/^(['"])(.*)\1$/, '$2');
  // A built path is read by the other rules; a network path is not opened here (no hit).
  if (!file || /[$`*?{}]/.test(file) || /^(?:\\\\|\/\/)/.test(file)) return null;
  const abs = path.resolve(cwd || process.cwd(), drivePath(file));
  // The hooks (hook-*.mjs) are not queue scripts, as in lib/shellCommands.js orchestratorScripts. The folder decides,
  // so a copy that does not exist yet is caught too.
  if (!/^hook-/i.test(path.basename(abs)) && (inOrchestrator(path.dirname(abs)) || inOrchestrator(realFolder(abs))))
    return { file, script: null, why: 'a script in an orchestrator folder' };
  const text = readHead(abs);
  if (text === null) return null;
  const h = SCRIPT_HEADER.exec(text);
  if (h && SC.orchestratorScripts().has(h[1].toLowerCase())) return { file, script: h[1].toLowerCase(), why: `its header names ${h[1]}.mjs` };
  const imp = orchestratorImport(text, realFolder(abs));
  if (imp) return { file, script: null, why: `it imports ${imp}, in an orchestrator folder` };
  return null;
}

/**
 * Is a script this command runs an orchestrator script under another name or place? Returns null, or
 * { file, script (the orchestrator script's name, or null when only the place or an import says so), why }.
 * @param {string[]} t @param {number} i0 @param {string} [cwd] the folder a relative path is read from
 */
function internalScriptCopy(t, i0, cwd) {
  for (const word of scriptFilesOf(t, i0)) {
    const hit = scriptFileCopy(word, cwd);
    if (hit) return hit;
  }
  return null;
}

/** The deny reason for an orchestrator script copy, with the way out: the real command, or the orchestrator runs it. */
function scriptCopyReason(copy) {
  const name = copy.script;
  const allowed = name !== null && Object.hasOwn(AGENT_QUEUE_COMMANDS, name) && AGENT_QUEUE_COMMANDS[name] !== false;
  const what = name ? `the orchestrator's ${name}.mjs` : 'an orchestrator script';
  return withNext(
    `\`${copy.file}\` is ${what} under another name or place (${copy.why}). The guard reads the script, not only its ` +
      `name: a copy is refused like the original.` +
      (allowed ? '' : ` ${name ? `${name}.mjs` : 'It'} is the orchestrator's: the orchestrator runs it.`),
    allowed
      ? `\`${NAMES.CLI_NAME} ${name} …\` on its own line (the real script).`
      : 'put what you need from it in track-result.md, or ask with ravenseat question; the orchestrator runs it.',
  );
}

/** The queue commands that write queue.config.json: denied to an agent even with agentGuard.queueRules off. */
const CONFIG_WRITERS = Object.freeze(['settings', 'route', 'share', 'backup', 'private', 'checks', 'cloud', 'kickstart', 'doctor', 'hooks', 'plugins', 'issues']);

/** Only `issues security-check` writes the config; the rest of `issues` stays free with queueRules off. */
const issuesOther = (name, args) => name === 'issues' && (args.length === 0 || (/^-{0,2}[a-z]+(?:-[a-z]+)*$/.test(args[0]) && args[0] !== 'security-check'));

/** PLUGIN-FORMAT-1: the plain hooks and plugins list (no word, `list` or `help`) only reads. Free with queueRules off only. */
const hooksListOnly = (name, args) =>
  ['hooks', 'plugins'].includes(name) && readOnlyArgs(args, { words: (w) => w.length === 0 || (w.length === 1 && ['list', 'help'].includes(w[0])) });

/** The files that are the ravenseat CLI: this plugin's script and its two starters. */
const CLI_FILES = [['..', 'ravenseat.mjs'], ['..', '..', '..', 'bin', 'ravenseat'], ['..', '..', '..', 'bin', 'ravenseat.cmd']].map((p) => path.join(__dirname, ...p));

/**
 * Does the command start ravenseat itself (`ravenseat …`, `node …/ravenseat.mjs …`), not queue.mjs or another script? A
 * bare name is the one on the PATH. A path counts only when it leads to this plugin's own CLI: a link or a copy with that
 * name can be any script. `cwd` is null when it is not known (after a cd): a relative path then does not count. A word
 * before the command (`PATH=x`, `env -C x`) can change the program or the folder, so nothing counts behind one.
 */
function viaCli(t, i0, cwd) {
  if (i0 > 0) return false;
  const PK = require('./pathKey.js');
  const isFile = (w) => {
    const p = drivePath(String(w ?? ''));
    if (!p || (!cwd && !path.isAbsolute(p))) return false;
    const key = PK.key(path.resolve(cwd ?? '', p));
    return CLI_FILES.some((f) => PK.key(f) === key);
  };
  if (SC.commandWord(t[i0]) === 'node') return isFile(t[i0 + 1]);
  return NAMES.isCliName(SC.commandWord(t[i0])) && (!/[\\/]/.test(t[i0]) || isFile(t[i0]));
}

/**
 * FRICTION-READS-1, FRICTION-CUT-1: does the call only print a usage text? The rule of ravenseat.mjs asksHelp, which turns
 * the call into `help <command>` before anything runs: --help first or last for a queue command (not heavy or relay, which
 * pass their words on), anywhere for a script. The board has its own --help, alone. queue.mjs run by hand does not know it.
 * Every word must be plain and none may be `--`: a word the shell fills in could be the `--` that ends the rule.
 */
function onlyHelp(call, where) {
  const { name, args } = call;
  if (where.viaCli !== true || !args.every((x) => /^[\w./:=-]+$/.test(x) && x !== '--')) return false;
  if (name === 'queue-board') return args.length === 1 && args[0] === '--help';
  const isHelp = (x) => x === '--help' || x === '-h';
  if (require('./cliHelp.js').QUEUE_COMMANDS.includes(name)) return isHelp(args[0]) || (!['heavy', 'relay'].includes(name) && isHelp(args.at(-1)));
  return name !== 'queue' && SC.orchestratorScripts().has(name) && args.some(isHelp);
}

/** The deny reason for a queue agent's call of the queue CLI, or null (allowed). */
function agentQueueReason(call, where = {}) {
  const name = String(call.name);
  const shown = name ? `${NAMES.CLI_NAME} ${name}` : NAMES.CLI_NAME;
  // GUARD-MSG-1: the plain words of the call (the shell's escapes dropped), for the Next: lines below.
  const plain = (x) => String(x).replace(/[\\$'"`{}]/g, '');
  // AUD-B3-6 (log review 17.12, point 8): a Windows path argument (`C:\Users\…`, `.\x`) kept its words but lost its
  // backslashes (`C:Users…`), so the Next: line failed when copied. Such a path keeps them, in double quotes; the
  // Next: line is only text, it allows nothing.
  const winPath = (x) => /^(?:[A-Za-z]:\\|\.{1,2}\\)[^$'"`{}]*$/.test(String(x));
  const plainArg = (x) => (winPath(x) ? `"${x}"` : plain(x));
  const plainCall = (args) => `\`${[NAMES.CLI_NAME, plain(name), ...args.map(plainArg)].filter(Boolean).join(' ')}\` on its own line.`;
  // fr678 fix round 1 (review M1, also before fr678): the shell drops a backslash and reads `$'…'` and `${X:-…}`, the
  // reading here does not, so `--for\ce`, `$'--force'` and `se\ttings` passed the checks below. A command name must be
  // plain, and so must any flag once those characters are gone; --by takes only a plain name.
  if (name && !/^[A-Za-z0-9-]+$/.test(name))
    return withNext(`\`${shown}\`: a queue agent writes the command name plainly (no backslash, \`$\`, quote or backtick).`, plainCall(call.args));
  // OWNER-SAID (lib/approval/ownerSaid.js): the owner's line and how it was read are the main session's to record. Before the
  // help check, on every word after the program: the CLI takes the flag and its value out, so `--reading -h` is no call for help.
  const said = where.words.map((x) => String(x).split('=')[0]).find((x) => x === '--owner-said' || x === '--reading');
  if (said)
    return withNext(`A queue agent never speaks for the owner: leave \`${said}\` out (\`${shown}\`); ask the owner with ravenseat question.`, askNext(where));
  if (onlyHelp(call, where)) return null;
  const escaped = call.args.find((x) => {
    const flagName = String(x).split('=')[0];
    return /^[\\$'"`{]*-/.test(flagName) && /[\\$'"`{}]/.test(flagName);
  });
  if (escaped)
    return withNext(`\`${escaped}\`: a queue agent writes its flags plainly (no backslash, \`$\`, quote or backtick in a flag) (\`${shown}\`).`, plainCall(call.args));
  const flag = call.args.find(
    (x) =>
      x === '--allow-guard' ||
      x === '--allow-secret' ||
      x === '--allow-unreviewed' ||
      x === '--allow-no-test' ||
      /^--force/.test(x) ||
      /^--key-file(=|$)/.test(x),
  );
  if (flag)
    return withNext(
      `\`${flag}\` is the orchestrator's and the owner's override; a queue agent never passes it (\`${shown}\`).`,
      `${plainCall(call.args.filter((x) => x !== flag))} If it still stops, put the blocker in track-result.md.`,
    );
  const by = call.args.findIndex((x) => x === '--by' || x.startsWith('--by='));
  if (by >= 0) {
    const who = call.args[by].startsWith('--by=') ? call.args[by].slice(5) : call.args[by + 1];
    if (['owner', 'theboard'].includes(String(who ?? '').trim().toLowerCase()) || !PLAIN.test(String(who ?? '')))
      return withNext(`A queue agent never acts as the owner (\`--by ${who}\`, --by takes a plain name); ask the owner with ravenseat question.`, askNext(where));
  }
  // agentGuard.queueRules false (relaxed): the allow-list is off, but an agent still never changes a setting (the queue
  // config writers below) and never passes an override or --by owner (above), so it cannot switch a guard off itself.
  if (where.relaxed) {
    const reads = hooksListOnly(name, call.args) || issuesOther(name, call.args) || (typeof AGENT_QUEUE_COMMANDS[name] === 'function' && AGENT_QUEUE_COMMANDS[name](call.args));
    const does = ['hooks', 'plugins'].includes(name) && call.args[0] === 'test' ? 'runs the user\'s hooks, which only the owner does' : 'writes queue.config.json, which only the owner changes';
    return CONFIG_WRITERS.includes(name) && !reads ? withNext(`\`${shown}\` ${does} (agentGuard.queueRules off does not cover it).`, askNext(where)) : null;
  }
  if (name === 'add') return agentAddReason(call, where);
  // OF-1: a track adds free files to its own task, only as `edit <own id> --add-files <files>` (no --by, no folder).
  if (name === 'edit' && call.args.some((x) => x === '--add-files' || x.startsWith('--add-files='))) return trackAddFilesReason(call, where);
  const key = name === 'help' ? '' : name;
  const rule = Object.hasOwn(AGENT_QUEUE_COMMANDS, key) ? AGENT_QUEUE_COMMANDS[key] : false;
  if (rule === true) return null;
  if (typeof rule === 'function') {
    if (rule(call.args)) return null;
    return withNext(
      `\`${shown} ${call.args.join(' ')}\` writes; a queue agent only runs its read-only form. Allowed: ${AGENT_QUEUE_LIST}. Put what should change in your report: the owner decides.`,
      `put the change in track-result.md; to read, \`${shown}${name === 'setup' ? ' --dry' : ''}\` on its own line.`,
    );
  }
  if (Array.isArray(rule)) {
    const sub = call.args.find((x) => !x.startsWith('-'));
    if (rule.includes(sub)) return null;
    return withNext(
      `\`${shown} ${sub ?? ''}\`: a queue agent only reads here (\`${shown} ${rule.join('|')}\`).`,
      `\`${shown} ${rule[0]}\` on its own line; put a change in track-result.md.`,
    );
  }
  return withNext(
    `\`${shown}\` is not for queue agents: merging, status changes, edits, approvals, answers and undo belong to the ` +
    `orchestrator and the owner. Allowed: ${AGENT_QUEUE_LIST}. Put what you need in track-result.md or ask with ravenseat question.`,
    call.args.includes('--help') ? `\`${NAMES.CLI_NAME} help ${name}\` on its own line prints its usage.` : askNext(where),
  );
}

/** A setting's choice: the value when it is one of `list`, else the default (a malformed value never weakens). */
const choice = (v, list, dflt) => (list.includes(v) ? v : dflt);

/** Does the command line look like a push (git and the word push / send-pack)? Used when it cannot be read. */
// The push word followed by "-" is PowerShell's Push-Location (04.12), never git's verb (git has no push-* subcommand).
const pushShaped = (command) => /git/i.test(command) && /\bpush\b(?!-)|send-pack/i.test(command);
/**
 * pg2 R1 (04.12), the main session only: git and the push verb close together, so prose, a JS `.push(` and a YAML
 * `push:` far from any git word in a line with an unread part ask no more (19 of 44 false asks in a replay of 6,314
 * main-session commands). Kept: the precise shape (looksLikePush), send-pack, and git within 40 characters of push on
 * one line, either order, `.push(` included, so `require('simple-git')().push()`, `spawnSync('git',['push'])`,
 * `'git '+'push'` and `{args:['push'],bin:'git'}` still ask. Checked against those and the attack tests in
 * pushGuard.test.ts (pg2). Left: a push built from a git word more than 40 characters away (or on another line) in
 * inline code; queue agents keep pushShaped and the looksLikePush backstop.
 */
const pushShapedMain = (command) =>
  SC.looksLikePush(command) ||
  /send-pack/i.test(command) ||
  /\bgit\b[^\n]{0,40}?\bpush\b(?!-)|\bpush\b(?!-)[^\n]{0,40}?\bgit\b/i.test(command);
/**
 * pg2 fix round 1 (H3): the window is for prose and plain command lines only. Code the reading cannot follow keeps the
 * whole-text test (pushShaped: git anywhere, push as a word anywhere): inline interpreter code (`node -e`, `python -c`
 * …, its words up to the end of the command, across lines), a line with eval / iex / Invoke-Expression, and the body of
 * every heredoc that does not go into a plain file or `git commit -F -` (heredocCode). Checked against `const bin='git'`
 * on one line and spawnSync(bin,['push',…]) on the next, git and push 60 characters apart, and `require('nodegit')`.
 */
const EVAL_WORD = /(?:^|[\s;&|({`'"])(?:eval|iex|invoke-expression)(?=$|[\s;&|)}`'"(])/i;
function opaqueCodeTexts(command, read, heredocs) {
  const texts = [...heredocs];
  for (const c of read.commands)
    if (c.opaque && /^inline /.test(c.opaque)) texts.push(c.t.slice(c.i0 + 1).join(' '));
  if (EVAL_WORD.test(command)) texts.push(command);
  return texts;
}
const mainPushShaped = (command, read, heredocs) =>
  pushShapedMain(command) || opaqueCodeTexts(command, read, heredocs).some((x) => pushShaped(x) || (/git/i.test(command) && /\bpush\b(?!-)/i.test(x)));
/**
 * The push verb as a word of its own (rest5 fix round 1), for a line whose program is built at run time: at the start, or
 * after a space, a quote, a backtick, = or a separator, and followed by the end, a space, a quote, a backtick or a
 * separator. Not part of a file name (`push.md`, `hook-push-guard.mjs`).
 * rest5 fix round 2: also inside a parameter expansion (`${v:-push}`, `{push}`) and before a redirection, a closing
 * brace or a line continuation (`push>/dev/null`, `push}`, `push\`), which round 1 had let through.
 */
// IN-12 #10: commands that only read. find, awk and sed are left out (they can run a program or write a file).
const READ_WORDS = new Set([
  'wc', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'less', 'more', 'ls', 'sort', 'uniq', 'cut', 'tr',
  'echo', 'printf', 'true', 'false', 'test', '[', '[[', 'read', 'basename', 'dirname', 'stat', 'file', 'diff',
  'done', 'fi', 'esac', 'then', 'else', 'do', 'get-content', 'select-string', 'measure-object', 'select-object',
]);
const READ_GIT = new Set(['show', 'log', 'diff', 'status', 'blame', 'ls-files', 'grep', 'rev-parse', 'shortlog', 'cat-file']);
function readOnlyCommand(c) {
  if (c.opaque || c.built) return false;
  const g = SC.gitInvocation(c.t, c.i0);
  // A -c or --config-env before the subcommand can set a pager or a diff program: not a plain read.
  if (g) return !g.aliasFromEnv && !g.shell && READ_GIT.has(String(g.sub).toLowerCase()) &&
    !c.t.slice(c.i0 + 1).some((x) => /^(-c|--config-env)/.test(x));
  return READ_WORDS.has(String(c.t[c.i0] || '').toLowerCase());
}
// FL-9 #2: PowerShell's `foreach ($f in <list>) { … }` reads as a command `foreach` and a command `$f in <list>` whose
// word is a variable (opaque). It is a loop header, not a hidden program, when the list is a variable or a read
// (ls, dir, Get-ChildItem or a READ_WORDS command) and has no push word. The body is judged as before.
const LIST_WORDS = new Set(['ls', 'dir', 'gci', 'get-childitem']);
function psLoopHeader(commands, i) {
  const c = commands[i];
  const p = commands[i - 1];
  if (!c || !p || p.t.length !== p.i0 + 1 || String(p.t[p.i0]).toLowerCase() !== 'foreach') return false;
  const t = c.t.slice(c.i0);
  if (t.length < 3 || !/^\$\w+$/.test(t[0]) || String(t[1]).toLowerCase() !== 'in') return false;
  const list = String(t[2]).toLowerCase();
  const plain = (t.length === 3 && /^\$\w+$/.test(t[2])) || LIST_WORDS.has(list) || READ_WORDS.has(list);
  return plain && !t.slice(2).some((x) => PUSH_WORD.test(x) || /^\$\(|`/.test(x));
}
/**
 * FRICTION-2612: the statements a line starts with that only set a PowerShell variable to a constant in one word
 * (`$env:CI=1; $x=$true;`, the values of PS_CONST_ASSIGN in approval/shellWrites.js), each ended by `;`, a newline or the
 * end. Fix round 1 (M1): only at the start of the line, where no call operator (`&&&$x=1`), dot, pipe, quote or runner
 * (`heavy -- $x=1`, whose shell gets the value of x) can stand before one; anywhere else such a word stays unread.
 */
const PS_CONST_HEAD = /^(?:[ \t\r\n]*\$(?:env:)?[A-Za-z]\w*=(?:\$(?:null|true|false)|-?\d+(?:\.\d+)?)[ \t]*(?:;|\r?\n|$))+/i;
/**
 * Has the line a command word that is only known at run time? In the PowerShell tool the constants it starts with run
 * nothing, so the rest is read without them. Bash splits `$x=1` into the words of x, so a Bash line is read whole.
 */
function hidesProgram(command, read, tool, readOpts) {
  const built = (r) => r.commands.some((c) => c.built);
  if (!built(read)) return false;
  const rest = tool === 'PowerShell' ? String(command).replace(PS_CONST_HEAD, '') : command;
  return rest === command || built(SC.commandList(rest, 0, readOpts));
}

const PUSH_WORD = /(^|[\s"'`=;|&({]|:[-=+?])(push|send-pack)(?=$|[\s"'`;|&)<>\\}])/i;
/**
 * pg2 R1, the main session only: the line without the text of heredocs that no shell reads, for the hidden program
 * test (a built command word and the push word). JS or markdown sent to `node -`, `python -` or written with
 * `cat > "$S/x.mjs"` holds `${…}` and prose such as "the push guard", which read as a built command and a push word
 * (10 of the 19 R1 false asks). Only a quoted delimiter counts (an unquoted one runs $( ) in the text) and only when the
 * delimiter ends the line (a pipe after it could feed a shell); `bash <<'EOF'` and any other receiver keep the text.
 * The precise reading of the whole line is unchanged: a `git push` in such a text is still found, and git within 40
 * characters of push still asks (pushShapedMain). Left: a `$g push` line in a script written with cat and run later,
 * which the guard cannot see either when the script already exists.
 * pg2 fix round 1 (H4) and round 2 (owner decision, fail closed): the receiver must not run its input, and the caller
 * uses this view only on a fully read line (SC.fullyRead). Only `cat > plain/literal/path` counts: no `$NAME` (the
 * re-review wrote `cat > "$S/a.sh"` and then ran it), no `>(…)`, quotes, parentheses or a pipe; no interpreter
 * (`node -`) and no `git commit -F -`.
 */
const CAT_TO_FILE = /^cat\s*>\s*[\w./:\\-]+$/;
const fileReceiver = (receiver) => CAT_TO_FILE.test(receiver);
function withoutReaderHeredocs(command) {
  const lines = String(command || '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /^(.*?)<<(-?)\s*(['"])([A-Za-z_][\w-]*)\3\s*$/.exec(lines[i]);
    if (!m) continue;
    const receiver = m[1].split(/;|&&|\|\|/).pop().trim();
    if (/[#'"`$]/.test(m[1]) || !fileReceiver(receiver)) continue;
    const isEnd = (l) => (m[2] ? l.replace(/^\t+/, '') : l) === m[4];
    const end = lines.findIndex((l, n) => n > i && isEnd(l));
    if (end > i) i = end;
  }
  return out.join('\n');
}
/**
 * pg2 fix round 1 (H3): the bodies of the heredocs that are code, quoted delimiter or not: every receiver but a plain
 * file (`cat > path`) and `git commit -F -`. The main session keeps the whole-text push test on them.
 */
function heredocCode(command) {
  const lines = String(command || '').split(/\r?\n/);
  const code = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.*?)<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\3/.exec(lines[i]);
    if (!m) continue;
    const receiver = m[1].split(/;|&&|\|\|/).pop().trim();
    const isEnd = (l) => (m[2] ? l.replace(/^\t+/, '') : l) === m[4];
    const end = lines.findIndex((l, n) => n > i && isEnd(l));
    const quotedAtEnd = /^(.*?)<<(-?)\s*(['"])([A-Za-z_][\w-]*)\3\s*$/.test(lines[i]);
    if (!(quotedAtEnd && fileReceiver(receiver))) code.push(lines.slice(i + 1, end > i ? end : lines.length).join('\n'));
    if (end > i) i = end;
  }
  return code;
}
/**
 * PERM-12D fix round 2, the main session's unread push line: does the push (or another critical shape) sit in a part
 * the reading could not see into? True for a command word built at run time, any unread text the reading could not
 * place (read.unsure), a pipe into a shell or a runner of built text, an unread command whose own words name push, and
 * a heredoc body sent to a program that names push. False only when every unread part is script or inline code whose
 * words and body name no push: then the push word is in text the reading saw (a commit message beside a script).
 * Fails closed (true) on anything it does not recognise.
 */
function pushInHiddenPart(command, read, every) {
  if (read.commands.some((c) => c.built) || read.unsure.length) return true;
  // git anywhere with push anywhere in the hidden part (nodegit's remote.push(...), an exec string) counts as a push.
  const critical = (s) =>
    PUSH_WORD.test(s) || (/git/i.test(s) && /push|send-pack/i.test(s)) || /\b(?:deploy|gh|eval|iex|invoke-expression)\b|--allow-|--force|--i-understand/i.test(s);
  if (heredocCode(command).some(critical)) return true;
  const opaque = every.filter((c) => c.opaque);
  if (!opaque.length) return true;
  return opaque.some((c) => {
    const words = (c.t ?? []).slice(c.i0 ?? 0).map(String);
    // A program that reads its code from a heredoc on its own words (`node - <<'EOF'`): the body was checked above.
    const fromHeredoc = /pipe into a shell/.test(c.opaque) && words.some((w) => /^\d*<<(?!<)/.test(w));
    if (!fromHeredoc && /pipe into a shell|built at run time|only known at run time|script file|without a command|without a word|encoded PowerShell|find -exec|reads the pipe/.test(c.opaque)) return true;
    return critical(words.join(' '));
  });
}
/** Does the command line mention the queue CLI? Used when it cannot be read (queue agents only). */
const QUEUE_SHAPED = new RegExp(
  `(^|[\\s"'\`(;&|\\\\/])((?:${NAMES.CLI_PATTERN})(?:\\.mjs|\\.cmd)?|queue\\.mjs|merge-track\\.mjs)\\b`,
  'i',
);
const queueShaped = (command) => QUEUE_SHAPED.test(command);
/**
 * gh1 item 2: any orchestrator script the reading takes for a queue call (lib/shellCommands.js queueCall:
 * `node …/gates.mjs`, `./prepare-track.mjs` …), not only the CLI and queue.mjs/merge-track.mjs of QUEUE_SHAPED, so
 * queueCallUnread reads `gates.mjs ('--allow-gu'+'ard')` word for word too. Built once from the script folder.
 */
let SCRIPT_SHAPED = null;
const scriptShaped = () =>
  (SCRIPT_SHAPED ??= new RegExp(
    `(^|[\\s"'\`(;&|\\\\/])(?:${[...SC.orchestratorScripts()].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\.mjs\\b`,
    'i',
  ));

/**
 * fr678 fix round 2: the segments of a line, split on ; & | and newlines outside quotes (not on brackets, as
 * lib/shellCommands.js segments does), each as written (raw) and with its quoted text taken out (bare): single-quoted
 * text whole, double-quoted text except `$` and a backtick, which both shells expand there. `escapes`: a backslash in
 * double quotes escapes the next character (bash) or not (PowerShell, where `"x\"` ends the string).
 */
function plainSegments(command, escapes) {
  const s = String(command ?? '');
  const out = [];
  let raw = '';
  let bare = '';
  let quote = null;
  const cut = () => {
    if (raw.trim()) out.push({ raw, bare });
    raw = '';
    bare = '';
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      raw += ch;
      if (ch === "'") quote = null;
    } else if (quote === '"') {
      raw += ch;
      if (escapes && ch === '\\' && i + 1 < s.length) raw += s[++i];
      else if (ch === '"') quote = null;
      else if (ch === '$' || ch === '`') bare += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      raw += ch;
    } else if (/[;&|\n]/.test(ch)) cut();
    else {
      raw += ch;
      bare += ch;
    }
  }
  cut();
  return out;
}

/**
 * fr678 fix round 2 (re-review H1, H2): a queue call the guard cannot read word for word, as the text that hides it, or
 * null. The reading (lib/shellCommands.js) ends a segment at a bracket, so PowerShell's `ravenseat settings ('se'+'t')`
 * read as `settings` with no arguments; and PowerShell's stop-parsing token `--%` hands the rest to the program
 * unread. So in a segment that names the queue CLI: a bracket, `$`, a backtick, a brace or `--%` outside single quotes
 * (in double quotes only `$` and a backtick) is denied, read both with and without backslash escapes. A heredoc body
 * that goes into a plain file is no call (withoutReaderHeredocs). Friction: `$VAR` and `(…)` in a queue call's own
 * words outside single quotes; other segments of the line are not looked at. No setting: it only closes a bypass.
 */
function queueCallUnread(command) {
  const view = withoutReaderHeredocs(command);
  // gh1: also without the comments (SC.withoutComments), so an apostrophe in a comment does not quote the call away.
  const views = view.includes('#') ? [view, SC.withoutComments(view, 'posix'), SC.withoutComments(view, 'ps')] : [view];
  for (const v of views)
    for (const escapes of [true, false])
      for (const seg of plainSegments(v, escapes)) {
        if (!QUEUE_SHAPED.test(seg.raw) && !scriptShaped().test(seg.raw)) continue;
        const hit = /--%|\$\(|@\(|[()$`{}]/.exec(seg.bare);
        if (hit) return hit[0];
      }
  return null;
}

/**
 * gh1 item 1 (fail closed): a piece of the line (split on newlines and ; & | with no regard to quotes) that starts with
 * the queue CLI (`ravenseat …`, `node …/queue.mjs …`, `& …/ravenseat.cmd …`), for a line where the reading found no queue
 * call at all. Then the reading lost the call somewhere (a quote or comment it reads differently from the shell), and a
 * queue agent is denied. Heredoc text into a plain file is no call (withoutReaderHeredocs). Friction: a queue agent's
 * quoted text with a line or a `; ` piece that starts with the CLI name and no call beside it (a commit message);
 * the reason says how to write it. No setting: it only closes a bypass, and plain calls are read as before.
 * `ravenseat heavy -- <command>` is read as <command> (lib/shellCommands.js innerCommand), so the wrapper is dropped
 * and the command after `--` is judged instead.
 */
const QUEUE_CALL_HEAD =
  `^\\s*(?:[&.]\\s*)?(?:(?:node|bun|deno)(?:\\.exe)?\\s+(?:-\\S*\\s+)*)?["']?(?:[^\\s"']*[\\\\/])?` +
  `(?:(?:${NAMES.CLI_PATTERN})(?:\\.mjs|\\.cmd|\\.exe)?|queue\\.mjs|merge-track\\.mjs)(?=$|[\\s"'])`;
const QUEUE_CALL_START = new RegExp(QUEUE_CALL_HEAD, 'i');
const HEAVY_WRAPPER = new RegExp(`${QUEUE_CALL_HEAD}["']?\\s+heavy(?:\\s+\\S+)*?\\s+--(?=\\s|$)`, 'i');
/** gh1 fix round 1 item 5: a piece that starts with the GitHub CLI (`gh`, `gh.exe`, a path to it, after `&` or `.`). */
const GH_CALL_START = /^\s*(?:[&.]\s*)?["']?(?:[^\s"']*[\\/])?gh(?:\.exe)?["']?(?=$|\s)/i;
/**
 * The whole call a piece or a read command stands for, as one plain string (quote characters dropped, words joined by
 * one space): the queue command and its arguments, or the words after gh; null = not that kind.
 */
const plainCall = (words) => words.map((x) => String(x).replace(/["'`]/g, '')).join(' ').replace(/\s+/g, ' ').trim();
const queueKey = (t, i0) => {
  const c = SC.queueCall(t, i0);
  return c ? plainCall([c.name, ...c.args]) : null;
};
const ghKey = (t, i0) => (SC.commandWord(t[i0]) === 'gh' ? plainCall(t.slice(i0 + 1)) : null);
/**
 * fix round 2 item 3: the line as the piece split sees it, without text that only feeds `git commit`: the body of a
 * heredoc into `git commit -F -` / `--file=-` and a quoted -m/--message value (a message line that starts with gh or
 * the CLI is no command). Its `$( … )` is still read by the reading itself, which works on the whole line.
 */
function withoutCommitText(command) {
  const lines = withoutReaderHeredocs(command).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /\bgit\s+commit\b[^\n]*?(?:\s-F\s*|\s--file[=\s]\s*)-\s[^\n]*?<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(`${lines[i]} `);
    if (!m) continue;
    const end = lines.findIndex((l, n) => n > i && l.replace(/\r$/, '').replace(/^\t+/, '') === m[2]);
    if (end > i) i = end;
  }
  return out.join('\n').replace(/(\bgit\s+commit\b[^\n]*?\s(?:-m|--message)(?:=|\s+))("(?:[^"\\]|\\.)*"|'[^']*')/g, "$1''");
}
/** True when a quote is still open at the end of the text (bash rules: '…' literal, "…" and bare text with \ escapes). */
function openQuote(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (c === '\\') i++;
    else if (quote === '"') {
      if (c === '"') quote = null;
    } else if (c === "'" || c === '"') quote = c;
  }
  return quote !== null;
}
/**
 * gh1 fix round 1 item 1 and fix round 2 item 2 (review H1, H2): ONE reading must have read, at the top level, a call
 * for EVERY piece (the line split on newlines and ; & | with no regard to quotes, the heavy wrapper dropped) that starts
 * with the CLI (or gh, item 5), matched on the whole call: the command and all its arguments. A nested call
 * (`bash -c "ravenseat settings --json"`) never covers a top-level piece, and `settings --json` never covers a hidden
 * `settings set …`. Each read call covers one piece. Returns the pieces with no call of their own (their tokens and
 * the start of the command word).
 * @param {string} command @param {{ commands: object[], readings?: object[][] }} read @param {RegExp} start
 * @param {(t: string[], i0: number) => string|null} keyOf
 */
function lostCalls(command, read, start, keyOf) {
  const pieces = [];
  const parts = withoutCommitText(command).split(/([\r\n;&|])/);
  for (let n = 0; n < parts.length; n += 2) {
    let piece = parts[n];
    while (HEAVY_WRAPPER.test(piece)) piece = piece.replace(HEAVY_WRAPPER, '');
    if (!start.test(piece)) continue;
    // A piece cut inside a quote (`ravenseat finding --text "a; b"`) is joined with what follows until the quote
    // closes, so it is matched whole: never by a shorter call that only starts the same way.
    while (openQuote(piece) && n + 2 < parts.length) {
      piece += parts[n + 1] + parts[n + 2];
      n += 2;
    }
    // read.bashOnly (GUARD-APOSTROPHE-1): the call has bash's words, so the piece gets them too.
    const t = SC.stripRedirects(SC.tokens(SC.withoutComments(piece.trim(), 'posix'), read.bashOnly));
    const i0 = SC.firstWordIndex(t);
    // `node --check` / `node -c` only parses the script (shellCommands queueCall gives null for it): no lost call.
    if (SC.commandWord(t[i0]) === 'node' && t.slice(i0 + 1).some((x, k, a) => (x === '--check' || x === '-c') && a.slice(0, k).every((y) => y.startsWith('-'))))
      continue;
    pieces.push({ t, i0, key: keyOf(t, i0) ?? '?' });
  }
  if (!pieces.length) return [];
  let best = pieces;
  for (const cs of read.readings ?? [read.commands]) {
    const calls = cs.filter((c) => !c.nested).map((c) => keyOf(c.t, c.i0)).filter((k) => k != null);
    const lost = pieces.filter((p) => {
      const at = calls.indexOf(p.key);
      if (at < 0) return true;
      calls.splice(at, 1);
      return false;
    });
    if (lost.length < best.length) best = lost;
    if (!best.length) break;
  }
  return best;
}
/**
 * pg3: a heredoc into an interpreter (`node - <<'EOF'`) and a script file run by a shell (`bash a.sh`, `source a.sh`,
 * `. ./a.sh`, `pwsh -File`) are parts the reading cannot follow, but a queue agent edits files that name the CLI that
 * way (`const f='cq.mjs'`) and runs the CLI through its bin script (`sh …/bin/ravenseat prepare-track …`). When only
 * such parts are unread, the unread-queue deny needs an override token in the line too (`A=--allow-guard node -
 * <<'EOF'` … `ravenseat merge 3 '+process.env.A`). The push tests are not narrowed.
 */
const SCRIPT_OR_CODE = /^a heredoc into |runs the script file|runs a script file/;
const OVERRIDE_SHAPED = /--allow-|--force|--i-understand|--key-file|--post\b|--(?:set-)?by\b/i;

/**
 * Assess one command.
 * context: {
 *   branch: string|null            current branch,
 *   environment: string|null           the contents of migrations.environmentFile (trimmed), null when the file does not exist,
 *   baseBranch?: string            default config().baseBranch,
 *   allowBranches?: string[]       config().push.allowBranches: other branches the main session may push,
 *   allowedBranchQuestion?: (name, src, remote) => string|null  the secret precheck for such a push (src: the refspec's
 *                                  source, `HEAD` when none; remote: the line's remote or null),
 *   proofBranches?: string[]       HF2-PUSH A1: patterns a plain push may reach with no push-branch question, as
 *                                  push.allowBranches does (the hook passes batch/* when push.ciProof is on); a forced
 *                                  push or a delete of them is not covered,
 *   migrations?: { pushCommand, environmentFile, allowedEnvironment }   default config().migrations,
 *   agentType?: string|null        the hook payload's agent_type; tracks, reviewers and helpers get the network guard,
 *                                  never push, and run only the allowed queue commands,
 *   knownPackage?: (name) => bool  is the npm package known (package.json or node_modules/.bin)? Only for guarded agents,
 *   agentPackages?: string[]       guards.agentPackages: npm names a guarded agent may npx anyway (agentPackagesOf
 *                                  checks each name again here),
 *   guardedTypes?: Set<string>    the guarded agent types beyond track/track-d; default trackGuard.queueAgentTypes(),
 *   agentGuard?: { enabled?, except?, subagent? }  the agentGuard setting (lib/agentGuard.js policyOf) and whether the
 *                                  payload came from a subagent (it has an agent_id); default: every subagent is guarded,
 *   batchQuestion?: () => string|null   the batch threshold question for a plain push of baseBranch (the hook reads
 *                                  git and base-health.json); asked only for the main session, and only when nothing
 *                                  else is found. null = no question.
 *   secretQuestion?: (src, remote) => string|null  the secret precheck question for the same push (lib/secretScan.js),
 *                                  same rules; called once per base target with what it sends.
 *   controlsQuestion?: () => string|null  the same push with no gates (lib/controls.js), same rules.
 *   tagOnBase?: (tag) => string|null  FR-19: the tag's commit (sha) when `tag` is a tag (and no branch of that name)
 *                                  whose commit is on <remote>/<baseBranch>, else null. Main session only.
 *   tagAsk?: boolean               push.tagAsk: true asks for such a tag push and for a plain `--tags` (Q-U2: the
 *                                  config default is on; absent here = deny),
 *   tagWord?: (tag, sha) => { ok, why?, ask? }  TAG-YES-1: ok true when the owner's newest chat line lets this one tag push
 *                                  through (lib/pushBatch.js pushYesCheck); else why, and ask when such a line can count,
 *                                  for the question. Main session only.
 *   otherBranches?: 'ask'|'deny'   push.otherBranches (Q-U2): 'ask' makes the main session's plain push of a branch
 *                                  outside push.allowBranches an approval ask (config default); absent here = deny,
 *   pushVerdict?: () => string|null  PCV: the reason when push-check's verdict for the tip is BLOCKED or could not be
 *                                  read (pushVerdictReason), else null. An approval ask in the main session, a deny
 *                                  for an agent that reaches a base push. Read only when nothing is denied.
 *   trackingDeny?: (branch, src, remote) => string|null  a push to that branch (the base or an allowed one; src what
 *                                  it sends, the refspec's source, `HEAD` when none; remote the line's) by the main session
 *                                  that carries a file that must stay out of git (lib/queueShare.js denyReason: the
 *                                  data folder, privatePaths, a shared file in a repo not known to be private). A
 *                                  reason is a deny, never a question: the file would leave the machine for good.
 *   deployCommands?: string[]      default config().deployCommands,
 *   unreadCommand?: string|boolean guards.unreadCommand (lib/shellCommands.js unreadMode): a variable or $( ) as the
 *                                  program, with no push word left, is denied for a queue agent ('agents', the
 *                                  default) and also asked in the main session ('all'),
 *   branchPrefix?: string          config().branchPrefix: a queue agent's `ravenseat add` must run on such a branch,
 *   trackTaskIds?: () => string[]  RV-OF1: the ids of the tasks whose `branch` is this branch, for a track's
 *                                  `edit <id> --add-files` (trackAddFilesReason); default taskIdsOnBranch (queue.json),
 *                                  read only for such a call whose id is not the branch name's,
 *   taskOrigin?: () => string      where the track's task came from: 'issue', 'plugin', 'other' or 'unknown' (default
 *                                  taskOriginOn, queue.json). Read only for a gh command that may show an issue,
 *   mainSession?: boolean          the call came from the main session (no agent_id); default: no agentType,
 *   tool?: string                  the hook's tool_name (Bash, PowerShell, Monitor); 'PowerShell' reads expression
 *                                  statements as PowerShell does, for the main session only (pg2 R2); 'Bash' reads a
 *                                  lone queue CLI or git commit call as bash alone (bashTool); any other keeps every reading,
 *   approvals?: { ask, boardPort?, tipOf? }  approvals.ask on: the main session's overrides ask (lib/approvalAsk.js
 *                                  overrideFinding; tipOf gives the short tip of a track branch for the reason),
 *   ownerPushQuestion?: () => string|null  push mode "owner": the question every plain push of baseBranch by the main
 *                                  session gets (lib/pushBatch.js ownerQuestion); an approval, see approvalAsk.forMode,
 *   releaseYes?: (release: object, folder: string|null) => { ok: boolean, why?: string|null }  RELEASE-YES-1, main session
 *                                  only: does the owner's chat yes let this one `gh release create` through (lib/pushBatch.js
 *                                  releaseYesCheck)? folder: where it runs after a cd (null: where the session is)
 *   mainCd?: (command: string) => { rest: string, folder: string }|null  the cd into the main folder in front of that line
 *                                  (lib/pushBatch.js mainCdOf)
 *   agentNetwork?: 'deny'|'ask'|'off'  guards.agentNetwork: the network guard for guarded agents (default deny; the
 *                                  node_modules write stays denied),
 *   unreadPush?: 'ask'|'off'        push.unreadAsk: a push the guard cannot read asks the main session (default) or
 *                                  passes (off); a queue agent is denied either way,
 *   cwd?: string                   the folder a relative script path is read from (FR-86 internalScriptCopy); default
 *                                  process.cwd(), the hook's folder,
 *   irreversible?: 'deny'|'ask'|'off'  push.irreversible: the main session's forced push, --all/--mirror, --tags and
 *                                  base delete (default deny; a subagent is always denied),
 * }
 * The command line is read with lib/shellCommands.js (nested shells, eval, $( ), subshells and inline git aliases
 * included). A part it cannot see into, in a line that looks like a push (or, for a queue agent, a queue CLI call),
 * gives ask for the main session and deny for a queue agent.
 * Returns null (no decision) or { decision: 'ask'|'deny', reason, rule }; rule is a short word the guard log records
 * With several matches the strictest wins (deny over ask).
 */
function assess(line, context = {}) {
  // FRICTION-CUT-1: in the Bash tool a search pattern and a stored queue text are words bash only hands over, so no rule
  // reads a command in them. The override check below (the owner's answers) reads the texts as written.
  const command = bashTool(context) ? SC.withoutInertText(String(line ?? ''), { bonus: true }) : line;
  const { baseBranch, migrations, deployCommands } = values(context);
  const guarded = isGuardedAgent(context.agentType, context.guardedTypes, context.agentGuard);
  // push.irreversible (owner request 02.12, off switches): the main session's forced push, --all/--mirror, --tags and
  // deleting the base: deny (default), ask or off. Any subagent stays at deny whatever the value.
  // agentGuard.queueRules (off switch, owner request 02.12): false lifts the queue agent rules (never push, no git
  // aliases or non-builtins, only the allowed queue commands, no migration run, unread push and push-shaped lines
  // denied); the agent then gets the main session's push rules. The network guard has its own switch, and the config
  // writers, override flags and --by owner stay denied (agentQueueReason relaxed).
  const agentRules = guarded && context.agentGuard?.queueRules !== false;
  // general-RV2 (review AUD-B3-1 security#1 L1): a subagent is a call with an agent_type OR one the caller marks as not
  // the main session (mainSession false: an agent_id without a type). The irreversible switch and the tag, other-branch
  // and forced-push questions below read this, as the base push reads `main`, so neither reading alone opens them.
  const subagent = Boolean(context.agentType) || context.mainSession === false;
  const irreversible = subagent ? 'deny' : choice(context.irreversible, ['deny', 'ask', 'off'], 'deny');
  // push.unreadAsk: a push the guard cannot read asks the main session (default) or, off, passes. Never a queue agent's.
  const unreadAsk = agentRules || choice(context.unreadPush, ['ask', 'off'], 'ask') === 'ask';
  // pg2: the narrowed readings (R1 pushShapedMain, R2 PowerShell expressions) are for the main session only. Any
  // subagent, guarded or not, keeps today's readings.
  // The main session (no agent_id; lib/agentGuard.js). V1 (P0-3): a subagent the agent guard leaves out (the default
  // for the user's own subagents since Q-U2) gets the main session's rules below, never weaker ones: the gh writes,
  // the overrides, the tracking deny and the secret question of an allowed branch; it never pushes the base.
  const main = context.mainSession ?? !context.agentType;
  const mainOnly = !guarded && main;
  const findings = [];
  let basePush = false;
  const baseSources = new Set();
  const allowedPushes = [];
  // HF2-PUSH A1: what each checked target sends: { name, src, remote } (src the refspec's source, `HEAD` when none is
  // named; remote the line's remote or null). The tracking deny and the secret checks read the commits from src, so
  // `git push origin <sha>:refs/heads/batch/x` is checked on <sha> even with no local batch/x branch.
  const baseSpecs = [];
  const allowedSpecs = [];
  // pg2 R2: the PowerShell tool's expression statements (`$id=$null`, `"$($_.x)"`) are no call, for the main session
  // only (context.tool is the hook's tool_name). Bash, a subagent and `pwsh -c` text are read strictly.
  const readOpts = { powershell: mainOnly && context.tool === 'PowerShell', bash: bashTool(context) };
  const read = SC.commandList(command, 0, readOpts);
  const unread = [...read.unsure];
  // A queue agent's `ravenseat add` is judged by the branch where it runs: a line that moves or repoints it first is not that branch.
  let moved = /\bQUEUE_[A-Z_]+\s*=/.test(command);
  if (guarded && read.commands.some((c) => SC.queueCall(c.t, c.i0))) {
    // GUARD-APOSTROPHE-1: one bash call with no bracket, `$` or backtick outside quotes has nothing PowerShell could hide.
    const hidden = read.bashOnly ? null : queueCallUnread(command);
    if (hidden)
      findings.push({
        decision: 'deny', rule: 'queue-command',
        reason: withNext(
          `A queue agent writes a ${NAMES.CLI_NAME} call word for word: \`${hidden}\` in it is evaluated by the shell, so the ` +
          'guard cannot read the call. Write the words plainly (text in single quotes is fine).',
          `\`${NAMES.CLI_NAME} <command> <id> <plain args>\` on its own line, with the value typed out instead of \`${hidden}\`.`,
        ),
      });
  }
  if (guarded && lostCalls(command, read, QUEUE_CALL_START, queueKey).length)
    findings.push({
      decision: 'deny', rule: 'queue-command',
      reason: withNext(
        `A line starts with ${NAMES.CLI_NAME}, but the guard could not read that call (a quote, comment or heredoc it ` +
        `reads differently from the shell?). Run the call on its own, with no comment or heredoc beside it; text that ` +
        'only names the CLI goes in a file (the Edit or Write tool).',
        `\`${NAMES.CLI_NAME} <command> <id> <plain args>\` alone in the Bash call (no comment, heredoc or second command).`,
      ),
    });
  // gh1 fix round 1 item 5 (review M3): the same for a line that starts with gh: ask (main session) or
  // deny (guarded agents), since a gh write the reading lost got no rule at all.
  // fix round 2 item 3: a lost piece that is a gh read is no write. Fix round 2 item 1: gh anywhere in a line with a
  // heredoc or here-string the reading cannot pair is treated as lost too (fail closed).
  const allLostGh = lostCalls(command, read, GH_CALL_START, ghKey);
  const lostGh = allLostGh.filter((p) =>
    guarded ? ghFinding(p.t, p.i0) !== null : !ghMainRead(p.t.slice(p.i0 + 1).map(String)),
  );
  const unpairedGh = read.unsure.includes(SC.HEREDOC_UNPAIRED) && (command.match(GH_WORD) || []).length > 0;
  if (lostGh.length || unpairedGh) {
    const reason =
      'A line starts with gh, but the guard could not read that command (a quote, comment, heredoc or here-string it ' +
      'reads differently from the shell?)';
    if (guarded)
      findings.push({ decision: 'deny', rule: 'gh-cli', reason: `${reason}. ${GH_REASON} ${require('./controlFiles.js').SHELL_WAY_OUT}` });
    // Round 5 (owner decision): asks whatever approvals.ask says. V1 (P0-3): an unguarded subagent too.
    else
      findings.push({ decision: 'ask', rule: 'gh-write', approval: true, reason: `Approval: ${reason}, so it may write to GitHub with the owner's login. ${GH_ASK_TAIL}` });
  }
  // read.all (pcv item 3): one entry per reading, as before the list was made once per place, since `moved` below
  // depends on the order (a cd in one reading before a queue call in the next).
  for (const c of read.all ?? read.commands) {
    const { i0 } = c;
    // FRICTION-CUT-1: a deploy or a migration behind an agent's `npx --prefix <folder>` is judged as behind plain npx.
    const t = (guarded && npxPrefix(c.t, i0)?.t) || c.t;
    if (c.opaque) unread.push(c.opaque);

    const g = SC.gitInvocation(t, i0);
    const sub = g ? String(g.sub).toLowerCase() : null;
    if (g && agentRules) {
      if (SC.isGitPush(g)) findings.push({ decision: 'deny', rule: 'agent-push', reason: AGENT_PUSH_REASON });
      else if (g.aliasFromEnv)
        findings.push({
          decision: 'deny', rule: 'git-alias-env',
          reason: `\`git ${g.sub}\` is an alias from an environment variable (--config-env); queue agents do not use git aliases.`,
        });
      else if (sub === 'config' && g.args.some((x) => /^alias\./i.test(x)))
        findings.push({
          decision: 'deny', rule: 'git-alias',
          reason: 'Queue agents do not define git aliases (git config alias.*): the push guard cannot see what they run.',
        });
      else if (sub === 'config' && configSetsExecKey(g.args))
        findings.push({
          decision: 'deny', rule: 'git-exec-key',
          reason:
            `Queue agents do not set git config keys that run a program (${configSetsExecKey(g.args)}): it would run at the ` +
            "orchestrator's next git command. Reading them (git config --get) is fine.",
        });
      else if (!SC.GIT_SUBCOMMANDS.has(sub))
        findings.push({
          decision: 'deny', rule: 'git-not-builtin',
          reason:
            `\`git ${g.sub}\` is not a git builtin (an alias from the git config?): queue agents use the plain git ` +
            'commands, so the guard can see what runs.',
        });
    } else if (g && sub === 'push') {
      const { template, force, all, tags, deletes, tagNames, sources, explicit = false, remote: pushRemote = null } = pushTemplate(g.args, context.branch || null);
      // pcv fix round 1 M1: what each base target sends, for push-check's verdict (context.pushVerdict below).
      const markBase = () => {
        basePush = true;
        template.forEach((m, i) => {
          if (m !== baseBranch || deletes.includes(m)) return;
          baseSources.add(sources[i] ?? 'HEAD');
          baseSpecs.push({ name: m, src: sources[i] ?? 'HEAD', remote: pushRemote });
        });
      };
      /** HF2-PUSH A1: the specs of the targets named in `names`, one per refspec (a name pushed twice keeps both sources). */
      const specsOf = (names) =>
        template.flatMap((m, i) => (names.includes(m) && !deletes.includes(m) ? [{ name: m, src: sources[i] ?? 'HEAD', remote: pushRemote }] : []));
      // The targets of a plain push (no forced push, --all or --tags in the way): the base, the allowed branches, a tag
      // on the base, the other branches and an unknown target. V1 (P0-1): a `--tags` push with refspecs runs this too,
      // so --tags only adds its question; V1 (P0-2): each part gets its own answer, the base the whole base path.
      const plainPush = () => {
        const named = template.filter((m) => m !== baseBranch && m !== '<unknown>');
        // HF2-PUSH A1: context.proofBranches (the CI proof's batch/* when push.ciProof is on) count as allowed for a plain
        // push only: no push-branch question, the same tracking deny and secret question. A forced push or a delete of
        // them is judged as before (forceAllowed reads push.allowBranches alone).
        const allowed = named.filter(
          (m) => !deletes.includes(m) && (allowedBranch(m, context.allowBranches) || allowedBranch(m, context.proofBranches)),
        );
        // FR-19 (push.tagAsk): a tag pushed as itself whose commit is already on the remote base asks the main session
        // instead of the deny below (context.tagOnBase, the hook's git reading: the short sha, or null for no such tag).
        // Only when every named target is such a tag or allowed, so a mixed push keeps its deny.
        const tagged =
          !subagent && context.tagAsk === true && typeof context.tagOnBase === 'function'
            ? named.filter((m) => !allowed.includes(m) && tagNames.has(m)).map((m) => ({ m, tag: tagNames.get(m), sha: context.tagOnBase(tagNames.get(m)) }))
            : [];
        const tagsOnBase = tagged.filter((x) => x.sha);
        const others = named.filter((m) => !allowed.includes(m) && !tagsOnBase.some((x) => x.m === m));
        allowedPushes.push(...allowed);
        allowedSpecs.push(...specsOf(allowed));
        // PUSH-WORD-ONLY-1: a proof push to a batch/ branch (proofBranches, not the owner's push.allowBranches) is a push:
        // without the owner's "push" it is one deny line (context.proofWord, lib/pushBatch.js proofWordCheck), never a dialog.
        for (const s of specsOf(allowed.filter((m) => allowedBranch(m, context.proofBranches) && !allowedBranch(m, context.allowBranches)))) {
          const why = typeof context.proofWord === 'function' ? context.proofWord(s.src, s.name) : null;
          if (why) findings.push({ decision: 'deny', rule: 'push-proof-word', reason: why });
        }
        // TAG-YES-1 (FR-204), TAG-GUARD-EASE-1 (FR-224): the owner's own "push" as the newest chat line, their yes to a
        // question that names this one tag, or their order of it, is the answer to this question (context.tagWord,
        // lib/pushBatch.js pushYesCheck); a push of anything beside the tag still asks.
        const word = tagsOnBase.length === 1 && template.length === 1 && typeof context.tagWord === 'function' ? context.tagWord(tagsOnBase[0].tag, tagsOnBase[0].sha) : null;
        if (tagsOnBase.length && !others.length && word?.ok !== true)
          findings.push({
            decision: 'ask', rule: 'push-tag', approval: true,
            reason:
              tagsOnBase
                .map((x) => `\`git push\` of tag ${x.tag}: its commit ${String(x.sha).slice(0, 7)} is already on the remote ${baseBranch}, so only the tag goes out. Say yes only if you asked for this tag (push.tagAsk).`)
                .join(' Also: ') +
              // TAG-GUARD-EASE-1: said only where such a line can count (lib/pushBatch.js pushYesCheck `ask`).
              (word?.ask === true ? ' It goes on the owner\'s own "push" as the newest chat line, or on a yes to a question that names the tag.' : '') +
              (word?.why ? ` (No line of yours counts for it yet: ${word.why}.)` : ''),
          });
        const withBase = template.includes(baseBranch);
        // Q-U2 (owner 12.12, push.otherBranches "ask", the config default): the main session's plain push of another
        // branch asks; a delete, an agent and push.otherBranches "deny" keep the deny.
        const othersAsk = !subagent && context.otherBranches === 'ask' && !others.some((m) => deletes.includes(m));
        if (others.length > 0 && othersAsk) {
          // The tracking deny and the secret question below run on such a branch as on an allowed one (a name the
          // template keeps as a possible tag is a ref all the same).
          allowedPushes.push(...others);
          allowedSpecs.push(...specsOf(others));
          // PUSH-DOCS-1: one named branch the owner asked for in the chat (context.branchWord, push mode owner) is answered.
          const spec = others.length === 1 && template.length === 1 ? specsOf(others)[0] : null;
          if (!(spec && typeof context.branchWord === 'function' && context.branchWord(spec) === true)) findings.push({
            decision: 'ask', rule: 'push-branch', approval: true,
            reason:
              `Push of ${others.join(', ')}: not the base branch (${baseBranch}), so the queue's batch and CI checks do not cover it.` +
              (withBase ? ` The same line also pushes ${baseBranch}, which gets the base branch's own checks.` : '') +
              ' Say yes only if you asked for this push (push.otherBranches; push.allowBranches lets it through without a question).',
          });
        } else if (others.length > 0) {
          findings.push({
            decision: 'deny', rule: 'push-branch',
            reason: `Push of ${others.join(', ')} is blocked: only baseBranch (${baseBranch}) is pushed, and in batches. Track branches are merged locally. For pull requests, the owner can allow branches with push.allowBranches in queue.config.json; ask them first.`,
          });
        }
        // Q-U2 (owner 12.12): a subagent the agent guard leaves out (the default for the user's own subagents) gets the
        // main session's rules, but never pushes the base: that stays the main session's call. V1 (P0-3): before the
        // unknown target's question, so `git push origin main HEAD` on a detached HEAD keeps the deny.
        const subagentBase = withBase && !guarded && !main;
        if (subagentBase)
          findings.push({
            decision: 'deny', rule: 'subagent-base-push',
            reason: `A subagent does not push baseBranch (${baseBranch}): leave the push to the main session, which asks the owner.`,
          });
        if (template.includes('<unknown>') && unreadAsk)
          findings.push({
            decision: 'ask', rule: 'push-unknown-branch',
            reason: `Could not determine which branch is pushed. Confirm that it is baseBranch (${baseBranch}).`,
          });
        if (withBase && !subagentBase) markBase();
      };
      // A branch in push.allowBranches is the owner's own (a pull request branch after a rebase): forced asks first. The
      // base, an unknown branch and an agent stay denied, and a delete or --all has its own rule below.
      const forceAllowed =
        force &&
        !all &&
        !tags &&
        !subagent &&
        !deletes.length &&
        template.length > 0 &&
        template.every((m) => m !== baseBranch && m !== '<unknown>' && allowedBranch(m, context.allowBranches));
      if (forceAllowed) {
        const secrets =
          typeof context.allowedBranchQuestion === 'function'
            ? template.map((name, i) => context.allowedBranchQuestion(name, sources[i] ?? 'HEAD', pushRemote)).filter(Boolean)
            : [];
        findings.push({
          decision: 'ask', rule: 'force-push-allowed',
          reason: [
            `Forced push of ${template.join(', ')} replaces that branch's history on the remote. It is allowed by push.allowBranches, so it is your call.`,
            ...secrets,
          ].join(' Also: '),
        });
      } else if ((force || all || tags || deletes.includes(baseBranch)) && irreversible !== 'off') {
        // push.irreversible (main session only; a subagent is always denied): deny (default), ask, or off (below: the
        // push is judged as a plain one, so a forced push of the base still gets the tracking check and its questions).
        const decision = irreversible === 'ask' ? 'ask' : 'deny';
        const blocked = decision === 'ask' ? 'needs your yes (push.irreversible ask)' : 'is blocked';
        // Q-U2 (owner 12.12): the main session's plain `git push --tags` asks under push.tagAsk (default on in the
        // config); forced, --all/--mirror, a base delete and every agent stay as push.irreversible says.
        const tagsAsk = tags && !force && !all && !deletes.includes(baseBranch) && !subagent && context.tagAsk === true;
        if (tagsAsk) {
          // V1 (P0-1): --tags only adds this question. The refspecs beside it are judged as a plain push: a delete stays
          // denied, another branch asks or is denied with its tracking and secret checks, the base gets its whole path,
          // and the dialog names them.
          const shown = explicit ? template.filter((m) => m !== '<unknown>') : [];
          findings.push({
            decision: 'ask', rule: 'push-tags', approval: true,
            reason:
              `\`git push --tags\` sends every local tag the remote lacks.` +
              (shown.length ? ` The same line also pushes ${shown.join(', ')}.` : '') +
              ' Say yes only if you asked for these tags (push.tagAsk).',
          });
          // With no refspec, `--tags` sends only tags (the current branch's base path below, as before).
          if (explicit) plainPush();
        } else if (force)
          findings.push({
            decision, rule: 'force-push',
            reason:
              decision === 'ask'
                ? `Forced push rewrites the remote's history and ${blocked}. Confirm that this is meant.`
                : 'Forced push is forbidden: shared history is never rewritten. Merge instead, and push normally. For your own pull request branch, the owner can add it to push.allowBranches in queue.config.json; then a forced push asks first.',
          });
        else if (all)
          findings.push({
            decision, rule: 'push-all',
            reason: `\`git push --all/--mirror\` pushes all branches and ${blocked}. Only baseBranch (${baseBranch}) is pushed.`,
          });
        else if (deletes.includes(baseBranch))
          findings.push({
            decision, rule: 'delete-base',
            reason: `Deleting baseBranch (${baseBranch}) on the remote ${blocked} (\`--delete\` or \`:${baseBranch}\`).`,
          });
        else
          findings.push({
            decision, rule: 'push-tags',
            reason: `\`git push --tags\` ${blocked}: only baseBranch (${baseBranch}) is pushed. Tags go by name, from your own terminal or with the owner's yes to a pattern in push.allowBranches.`,
          });
        if (((decision === 'ask' && !tagsAsk) || (tagsAsk && !explicit)) && template.includes(baseBranch) && !deletes.includes(baseBranch)) markBase();
      } else plainPush();
    } else if (g && (SC.isGitPush(g) || (g.aliasFromEnv && pushShaped(command)))) {
      // send-pack, `subtree push`, or an alias the guard cannot see: the main session confirms (push.unreadAsk).
      if (unreadAsk) findings.push({
        decision: 'ask', rule: 'push-unread-form',
        reason: `\`git ${g.sub}\` may push in a form the push guard does not assess. Confirm the target is baseBranch (${baseBranch}).`,
      });
    } else if (g && !guarded && sub === 'config' && g.args.some((x) => /^alias\./i.test(x)) && g.args.some((x) => PUSH_WORD.test(x))) {
      // pg3: a git alias for a push (`git config alias.pp push`, then `git pp -f origin main`): the later call is a
      // plain word the guard cannot tell from a builtin it does not know, so the main session confirms the alias itself.
      // Friction: only an alias whose value has the push word asks; `git config alias.st status` stays free. A queue
      // agent is denied any alias above; with agentGuard.queueRules off the owner has allowed aliases, so no ask there.
      if (unreadAsk) findings.push({
        decision: 'ask', rule: 'git-alias-push',
        reason: `\`git config alias.…\` defines a git alias that pushes; the push guard cannot read a later call of it. Confirm what it pushes (only baseBranch ${baseBranch}, never forced).`,
      });
    } else if (g && SC.isBuiltWord(g.sub)) {
      // A variable or a $( ) as the subcommand (`git $s origin x`, MC-3): the guard cannot tell a push from a status, so
      // the main session confirms, as for a target it cannot determine (a queue agent is denied above, git-not-builtin).
      if (unreadAsk) findings.push({
        decision: 'ask', rule: 'git-unread-subcommand',
        reason: `The git subcommand ${g.sub} is only known at run time, so the push guard cannot read it. Confirm it does not push, or only baseBranch (${baseBranch}), never forced.`,
      });
    }

    if (guarded) {
      const call = SC.queueCall(t, i0);
      const reason = call ? agentQueueReason(call, { words: t.slice(i0 + 1), branch: context.branch, branchPrefix: context.branchPrefix, trackTaskIds: context.trackTaskIds, moved, relaxed: !agentRules, viaCli: viaCli(t, i0, moved ? null : context.cwd || process.cwd()) }) : null;
      if (['cd', 'pushd', 'popd', 'chdir', 'set-location', 'push-location', 'pop-location', 'sl'].includes(String(SC.commandWord(t[i0])).toLowerCase())) moved = true;
      if (reason) findings.push({ decision: 'deny', rule: 'queue-command', reason });
      // FR-86: a script the name check did not find, read by its place and content (queueRules off: relaxed, no check).
      const copy = !call && agentRules ? internalScriptCopy(t, i0, context.cwd) : null;
      if (copy) findings.push({ decision: 'deny', rule: 'internal-script-copy', reason: scriptCopyReason(copy) });
      const migration = agentRules ? migrationMatch(t, migrations) : null;
      if (migration)
        findings.push({
          decision: 'deny', rule: 'migration-run',
          reason:
            `\`${migration}\` changes a database. Queue agents write the migration file and do not run it: the owner decides when ` +
            'it runs. Say in your result that it has not run.',
        });
    }

    const deploy = deployCommands.length ? deployMatch(t, deployCommands) : null;
    if (deploy)
      findings.push({
        decision: 'ask', rule: 'deploy',
        reason: `\`${deploy}\` is a deploy command (deployCommands in queue.config.json). Confirm that this should go live now.`,
      });

    if (
      migrations.pushCommand &&
      migrations.environmentFile &&
      isCommand(t, migrations.pushCommand)
    ) {
      const environment = context.environment;
      const allowedOnes = Array.isArray(migrations.allowedEnvironment) ? migrations.allowedEnvironment : [];
      if (environment !== null && environment !== undefined && !allowedOnes.includes(environment)) {
        findings.push({
          decision: 'deny', rule: 'migration-environment',
          reason:
            `Migration push to "${environment}" is blocked: ${migrations.environmentFile} points to an environment that is not in ` +
            `migrations.allowedEnvironment (${allowedOnes.length ? allowedOnes.join(', ') : 'empty list'}). Link to the correct environment first.`,
        });
      }
    }
  }
  // A part the reading could not see into (lib/shellCommands.js): when the line looks like a push (or, for a queue
  // agent, a queue CLI call), the main session confirms and a queue agent is stopped.
  // A variable or $( ) as the command word hides the program (MC-3): `$x$y push origin b` with x=gi, y=t has no "git"
  // in the line, so the word push is enough there. rest5 fix round 1: also a command word built in part (`gi$t`, a
  // backtick command, `& (gcm git)`), and the push word counts only as a word of its own (PUSH_WORD), so
  // `$EDITOR push.md` and a path like hook-push-guard.mjs are no push.
  // FRICTION-2612 (finding 466): PowerShell's `$env:CI=1` at the start of the line runs nothing, as the spaced form.
  const hiddenProgram = hidesProgram(command, read, context.tool, readOpts);
  // IN-12 #10: a loop of reads (`for f in …; do wc -l "$f"; grep -c "git push" "$f"; done`) is unread only because of
  // its keyword header. When every command the reading did follow is a read and nothing else is unsure, the push word
  // is in a pattern or a file name, not a push: no question.
  // FL-9 #2: also PowerShell's foreach header (psLoopHeader), whose variable word is the only thing left unread.
  // read.all (pcv item 3): the header test reads neighbours, so it runs on the list with one entry per reading, where
  // no entry was dropped between two others.
  const every = read.all ?? read.commands;
  const headers = every.filter((c, i) => psLoopHeader(every, i));
  const onlyReads =
    every.length > 0 &&
    every.every((c, i) => readOnlyCommand(c) || headers.includes(c) || headers.includes(every[i + 1])) &&
    unread.every((x) => /^a shell keyword the reading does not follow /.test(x) || headers.some((c) => c.opaque === x));
  if (unread.length && !onlyReads) {
    const why = [...new Set(unread)].join('; ');
    // pg2 R1: the main session reads the push shape near git, and the hidden program without the reader heredocs.
    // pg2 fix round 2 (owner decision, fail closed): only when the reading saw every part of the line (SC.fullyRead);
    // any other line keeps the a23dc05c rule as a whole.
    const narrow = mainOnly && SC.fullyRead(command, read);
    const hiddenPush = narrow
      ? (() => {
          const view = withoutReaderHeredocs(command);
          return PUSH_WORD.test(view) && (view === command ? hiddenProgram : SC.commandList(view, 0, readOpts).commands.some((c) => c.built));
        })()
      : hiddenProgram && PUSH_WORD.test(command);
    // pg3 fix round 3: a commit message or --grep value naming push counts as line text (a message strip was tried in
    // rounds 1-2 and dropped: it missed quotes, and a script on the line can read the message back from git). Known
    // false ask: a script or interpreter heredoc plus a commit naming push on one line; run the commit on its own.
    if ((narrow ? mainPushShaped(command, read, heredocCode(command)) : pushShaped(command)) || hiddenPush) {
      if (unreadAsk) findings.push(
        agentRules
          ? {
              decision: 'deny', rule: 'unread-push',
              reason: `The push guard cannot read this command (${why}) and it looks like a push. ${AGENT_PUSH_REASON}`,
            }
          : pushInHiddenPart(command, read, every)
          ? {
              // PERM-12D fix round 2: the push sits in the part the reading cannot see into (a built command word, an
              // exec string, a pipe into a shell, unpaired text): a push line, so it keeps its question.
              decision: 'ask', rule: 'unread-push',
              reason:
                `The push guard cannot read this command (${why}) and it looks like a push. Confirm what it pushes ` +
                `(only baseBranch ${baseBranch}, never forced).`,
            }
          : {
              // PERM-12D (owner 15.12): the unread part (a script or inline code) names no push; the push word is only in
              // text the reading saw. A deny with the readable form instead of a dialog: the same step split in two
              // calls gets its own rules.
              decision: 'deny', rule: 'unread-push',
              reason:
                `The push guard cannot read this command (${why}) and it looks like a push, so it is not run. ` +
                `Rewrite it readable: a push as a plain \`git push origin ${baseBranch}\` on its own (no variable, $( ), ` +
                'eval, bash -c or wrapper; the push rules then ask as usual); text that only names push (a note, a ' +
                'pattern) goes in a file through Write and is passed by name.\nNext: the same step written out as plain words, one command per call.',
            },
      );
    } else if (unread.some((x) => /encoded PowerShell/.test(x))) {
      // An encoded PowerShell command hides the whole line, the push words too (MC-3): nothing can be read, so it fails
      // closed, as an unknown target does (the main session's question: push.unreadAsk).
      if (unreadAsk) findings.push({
        decision: agentRules ? 'deny' : 'ask', rule: 'unread-encoded',
        reason: agentRules
          ? `The push guard cannot read this command (${why}). Queue agents run their commands as plain text.`
          : `The push guard cannot read this command (${why}). Confirm it does not push, or only baseBranch (${baseBranch}), never forced.`,
      });
    } else if (agentRules && queueShaped(command) && (!unread.every((x) => SCRIPT_OR_CODE.test(x)) || OVERRIDE_SHAPED.test(command)))
      findings.push({
        decision: 'deny', rule: 'unread-queue',
        // FR-6: the way out for a heredoc or inline script that only names the CLI (lib/controlFiles.js SHELL_WAY_OUT).
        reason:
          `The push guard cannot read this command (${why}) and it calls the queue CLI. Run ${NAMES.CLI_NAME} directly; allowed for queue agents: ${AGENT_QUEUE_LIST}. ` +
          require('./controlFiles.js').SHELL_WAY_OUT,
      });
    // guards.unreadCommand: a program that is only known at run time, with no push word left in the line
    // (`$x$y $p$q origin b`), is denied for a queue agent ('agents', the default by the owner's decision of 02.12.2026)
    // and also asked in the main session ('all').
    else if (hiddenProgram && (SC.unreadMode(context.unreadCommand) === 'all' || (SC.unreadMode(context.unreadCommand) === 'agents' && guarded)))
      findings.push({
        decision: guarded ? 'deny' : 'ask', rule: 'unread-command',
        reason:
          `The push guard cannot read this command (${why}): the program is only known at run time ` +
          '(guards.unreadCommand). Write the program by name' +
          (guarded
            ? '.\nNext: the same line with the program typed out (`git status`, `node <script>`, `npx vitest run <files>`), no variable or $( ) as the command word; if it cannot be typed out, put the need in track-result.md.'
            : `, or confirm it does not push, or only baseBranch (${baseBranch}), never forced.`),
      });
  }
  // The backstop for queue agents (rest5 fix round 2, point 0): a git word with the push verb in the subcommand position,
  // whatever wraps it (an unknown wrapper, a runner option the reading takes for the command, an escape it does not
  // know). The precise reading above still gives the main session its question; an agent is stopped here as well.
  if (agentRules && SC.looksLikePush(command))
    findings.push({
      decision: 'deny', rule: 'agent-push-shape',
      reason:
        `The line has git with the push verb after it. ${AGENT_PUSH_REASON} (A commit message that names a push is fine ` +
        'after -m; elsewhere, rephrase the words.)',
    });
  // The network guard applies to the queue's agents: tracks, reviewers and helper agents (never the orchestrator).
  // guards.agentNetwork (off switch, owner request 02.12): deny (default), ask (each network finding becomes a question)
  // or off (none). The node_modules write is not a network call and stays denied: it changes the main tree.
  if (guarded) {
    const network = choice(context.agentNetwork, ['deny', 'ask', 'off'], 'deny');
    for (const f of assessNetwork(command, context))
      if (f.rule === 'node-modules') findings.push(f);
      else if (network === 'ask') findings.push({ ...f, decision: 'ask' });
      else if (network === 'deny') findings.push(f);
  }
  // Whatever guards.agentNetwork says: a track, or any subagent on a track branch, whose task came from an issue.
  const live = subagent ? liveIssueFinding(command, read, allLostGh, context) : null;
  if (live) findings.push(live);
  // The main session's overrides (lib/approvalAsk.js, approvals.ask): merge with --allow-* or --force*, --i-understand,
  // --by owner, the owner's own acceptances and the board's API get Claude Code's permission dialog. A queue agent is
  // denied all of them above; V1 (P0-3): an unguarded subagent gets the main session's dialog.
  if (!guarded && context.approvals) {
    const override = require('./approvalAsk.js').overrideFinding(bashTool(context) ? SC.withoutSearchText(String(line ?? '')) : line, { ...context.approvals, tool: context.tool });
    if (override) findings.push(override);
  }
  // gh1 item 3: the main session's own GitHub writes (ghWriteFinding). Round 5 (owner decision): they ask whatever
  // approvals.ask says; dontAsk and bypassPermissions still turn the ask into a deny (approvalAsk.forMode).
  // V1 (P0-3): an unguarded subagent's too.
  if (!guarded) {
    const ghWrite = ghWriteFinding(command, read, { mainOnly, releaseYes: mainOnly && typeof context.releaseYes === 'function' ? context.releaseYes : null, mainCd: context.mainCd, powershell: readOpts.powershell });
    if (ghWrite) findings.push(ghWrite);
  }
  // The later steps run while nothing is denied; an ask before them shares their dialog.
  const noDeny = () => !findings.some((f) => f.decision === 'deny');
  // What must stay out of git (H3, H4): a deny before any question, for the base branch and the allowed ones alike.
  // An agent with agentGuard.queueRules off can push the base, so its push is checked too; V1 (P0-3): an unguarded
  // subagent's allowed branch as well (a queue agent with its rules on never pushes).
  if ((basePush || allowedPushes.length) && noDeny() && !agentRules && typeof context.trackingDeny === 'function') {
    // HF2-PUSH A1: each target with what it sends (its refspec source and remote), not the target's name alone.
    const specs = [...(basePush ? (baseSpecs.length ? baseSpecs : [{ name: baseBranch, src: 'HEAD', remote: null }]) : []), ...allowedSpecs];
    const reasons = [...new Set(specs.map((s) => context.trackingDeny(s.name, s.src, s.remote)).filter(Boolean))];
    // share.trackingGuard is always on (SAFETY-ALWAYS-ON-1, lib/alwaysOn.js): a tracking reason always denies; the old
    // "warn" value (context.trackingGuard) is ignored.
    if (reasons.length) findings.push({ decision: 'deny', rule: 'tracking', reason: reasons.join(' Also: ') });
  }
  // PCV (FR-20, FEEDBACK #81): push-check's verdict for the tip (context.pushVerdict, the hook's reading through
  // push-check's own functions). BLOCKED, or no verdict the guard could read, is an approval ask in the
  // main session (a deny in dontAsk and bypassPermissions, lib/approvalAsk.js forMode) and a deny for any agent that
  // reaches a base push (agentGuard off or excepted; a queue agent is denied every push above). Read only when nothing
  // is denied, so a forced push or a tracking deny costs no git call.
  // Fix round 1: the hook reads the verdict before the line runs, so it gets what the push sends (M1: sources, each
  // base target's refspec source) and the first command before the push that moves a ref (M2: movesRef); either one
  // that is not the base's own tip as it is now gives no verdict.
  // PUSH-PROVEN-SHA-1: `sent` also goes to the push questions below, so each reads the commit that goes out when the hook
  // accepts the source as one on the base (hook-push-guard.mjs baseCommit). alone: the push's remote and source when it is
  // all the line holds (lib/pushBatch.js pushAlone), else null: an earlier command can change what a sha names to git.
  const sent = () => {
    // Fix round 2: a source is the base by name only (git push resolves a name its own way, refs/heads and refs/tags
    // first, so a rev-parse of it can name another ref), and an agent pushes the base alone or after reads only.
    const branch = context.branch || null;
    const isBase = (s) => s === baseBranch || s === `refs/heads/${baseBranch}` || (branch === baseBranch && (s === 'HEAD' || s === '@'));
    return {
      sources: [...baseSources],
      otherSource: [...baseSources].find((s) => !isBase(s)) ?? null,
      alone: require('./pushBatch.js').pushAlone(command),
    };
  };
  if (basePush && noDeny() && typeof context.pushVerdict === 'function') {
    const branch = context.branch || null;
    const why = context.pushVerdict({
      ...sent(),
      movesRef: firstBeforeBasePush(read, branch, baseBranch, refMover),
      runsFirst: main ? null : firstBeforeBasePush(read, branch, baseBranch, (c) => (prePushRead(c) ? null : callWords(c))),
    });
    if (why && main)
      findings.push({ decision: 'ask', rule: 'push-verdict', approval: true, reason: `${why} Say yes only if you mean to push past it (push.mode).` });
    else if (why)
      findings.push({ decision: 'deny', rule: 'push-verdict', reason: `${why} An agent never pushes past push-check; leave the push to the main session.` });
  }
  // The secret precheck, the missing controls and the batch threshold: only for the orchestrator (no agent_type; tracks
  // never push) and only when nothing is denied. All the questions go in one dialog. In push mode "owner" the push asks
  // every time (context.ownerPushQuestion, lib/pushBatch.js ownerQuestion): an approval, so the
  // permission mode rule applies to it (lib/approvalAsk.js forMode).
  // The main-session flag, not "no agent_type" (AUD-B3-1): `claude --agent x` is a main session with an agent_type.
  if (basePush && noDeny() && main) {
    const owner = typeof context.ownerPushQuestion === 'function' ? context.ownerPushQuestion(sent()) : null;
    // HF2-PUSH A1: the secret precheck reads what each base target sends (`feat:main` sends feat).
    const secret =
      typeof context.secretQuestion === 'function'
        ? () => {
            const qs = baseSpecs.length ? baseSpecs.map((s) => context.secretQuestion(s.src, s.remote)) : [context.secretQuestion()];
            const shown = [...new Set(qs.filter(Boolean))];
            return shown.length ? shown.join(' Also: ') : null;
          }
        : null;
    const questions = [owner, ...[secret, context.controlsQuestion, context.batchQuestion].map((f) => (typeof f === 'function' ? f(sent()) : null))]
      .filter(Boolean);
    if (questions.length)
      findings.push({ decision: 'ask', rule: 'push-questions', reason: questions.join(' Also: '), ...(owner ? { approval: true } : {}) });
  }
  // A branch the owner allowed (push.allowBranches): no batch or CI question, but a secret is as bad on any branch.
  // V1 (P0-3): an unguarded subagent's too.
  if (allowedPushes.length && noDeny() && !guarded && typeof context.allowedBranchQuestion === 'function') {
    const questions = [...new Set(allowedSpecs.map((s) => context.allowedBranchQuestion(s.name, s.src, s.remote)).filter(Boolean))];
    if (questions.length) findings.push({ decision: 'ask', rule: 'allowed-branch-secret', reason: questions.join(' Also: ') });
  }
  if (findings.length === 0) return null;
  const denied = findings.find((f) => f.decision === 'deny');
  if (denied) return denied;
  // PERM-12D: the owner-line allow (lib/approvalAsk.js, a limit the owner asked for in the chat) stands only alone; any
  // other finding on the line wins over it.
  const allowed = findings.filter((f) => f.decision === 'allow');
  if (allowed.length === findings.length) return allowed[0];
  if (allowed.length) findings.splice(0, findings.length, ...findings.filter((f) => f.decision !== 'allow'));
  if (findings.length === 1) return findings[0];
  // Several questions: one dialog with all of them. An approval among them makes the whole answer one (its rule first).
  const approval = findings.find((f) => f.approval);
  return {
    decision: 'ask',
    rule: (approval ?? findings[0]).rule,
    reason: [...new Set(findings.map((f) => f.reason))].join(' Also: '),
    ...(approval ? { approval: true } : {}),
  };
}

// pcv fix round 1 M2: git commands that move a branch, HEAD or a tag a push may send. checkout and switch move HEAD
// (`git checkout feat && git push origin HEAD:main`); branch, tag and fetch only in their writing forms below.
const REF_MOVERS = new Set([
  'commit', 'merge', 'rebase', 'reset', 'pull', 'am', 'cherry-pick', 'revert', 'update-ref', 'symbolic-ref',
  'checkout', 'switch', 'bisect', 'filter-branch', 'replace',
]);
const QUEUE_MOVERS = new Set(['merge', 'merge-track', 'cloud', 'cloud-go']);

/** The command's words when it moves a ref (`git commit`, `ravenseat merge`), else null. Pure. */
function refMover(c) {
  const g = SC.gitInvocation(c.t, c.i0);
  if (g) {
    const sub = String(g.sub).toLowerCase();
    const args = g.args.map(String);
    const writes =
      REF_MOVERS.has(sub) ||
      !SC.GIT_SUBCOMMANDS.has(sub) ||
      (sub === 'branch' && args.some((a) => /^(-[a-zA-Z]*[fmMcC]|--force|--move|--copy)$/.test(a))) ||
      (sub === 'tag' && args.some((a) => /^(-[a-zA-Z]*f|--force)$/.test(a))) ||
      (sub === 'fetch' && args.some((a) => !a.startsWith('-') && a.includes(':')));
    return writes ? `git ${g.sub}` : null;
  }
  const q = SC.queueCall(c.t, c.i0);
  return q && QUEUE_MOVERS.has(q.name) ? `${NAMES.CLI_NAME} ${q.name}` : null;
}

// pcv fix round 2 (L): what an agent may run before a base push in the same line: git's reading commands (with
// readOnlyCommand's conditions: no -c or --config-env, no shell alias) and push-check. Anything else (a script, npm,
// cd, echo or cat, which a redirect turns into a write) leaves the agent's push without a verdict.
const PRE_PUSH_GIT = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'rev-list', 'describe', 'ls-files', 'ls-tree', 'cat-file', 'shortlog',
  'blame', 'grep', 'show-ref', 'for-each-ref', 'merge-base', 'name-rev',
]);
const PRE_PUSH_QUEUE = new Set(['push-check']);

/** True when the command only reads, before an agent's base push (PRE_PUSH_GIT, PRE_PUSH_QUEUE). Pure. */
function prePushRead(c) {
  if (c.opaque || c.built) return false;
  const g = SC.gitInvocation(c.t, c.i0);
  if (g)
    return !g.aliasFromEnv && !g.shell && PRE_PUSH_GIT.has(String(g.sub).toLowerCase()) &&
      !c.t.slice(c.i0 + 1).some((x) => /^(-c|--config-env)/.test(x));
  const q = SC.queueCall(c.t, c.i0);
  return Boolean(q && PRE_PUSH_QUEUE.has(q.name));
}

/** The words that name the command in a reason: `git commit`, `ravenseat merge`, or its command word. Pure. */
function callWords(c) {
  const g = SC.gitInvocation(c.t, c.i0);
  if (g) return `git ${g.sub}`;
  const q = SC.queueCall(c.t, c.i0);
  return q ? `${NAMES.CLI_NAME} ${q.name}` : String(c.t[c.i0] ?? '');
}

/**
 * pcv fix round 1 M2 and round 2: the first command before a push of the base in the same line that `pick` names
 * (refMover: one that moves a ref; for an agent in round 2: any that is not a read), within one reading of the line (a
 * nested `$( … )` is listed before the command around it, as the shell runs it), or null. Pure.
 */
function firstBeforeBasePush(read, branch, baseBranch, pick) {
  for (const list of read.readings ?? [read.all ?? read.commands]) {
    let first = null;
    for (const c of list) {
      const g = SC.gitInvocation(c.t, c.i0);
      if (first && g && String(g.sub).toLowerCase() === 'push' && pushTemplate(g.args, branch).template.includes(baseBranch)) return first;
      if (!(g && String(g.sub).toLowerCase() === 'push')) first = first ?? pick(c);
    }
  }
  return null;
}

/**
 * PCV (FR-20, FEEDBACK #81): the push guard's reason from push-check's verdict for the tip, or null. `verdict` is what
 * lib/pushBatch.js batchVerdict gives for the same inputs push-check reads (the batch, the base health, the full gate
 * or the delta proof, the blocked texts); null means the guard could not read one (`why` says what). BLOCKED and no
 * verdict give a reason with the push-check command; READY, LARGE, NOT YET (the batch question's matter) and NOTHING
 * give none. `to` (PUSH-PROVEN-SHA-1): the push sends this commit, not the base's tip, so the command names it. Pure.
 * @param {{ verdict: { verdict: string, reason: string } | null, tip?: string|null, base: string, cli?: string, why?: string|null, to?: string|null }} x
 */
function pushVerdictReason({ verdict, tip = null, base, cli = NAMES.CLI_NAME, why = null, to = null }) {
  const at = tip ? ` at ${String(tip).slice(0, 7)}` : '';
  const check = `${cli} push-check${to ? ` --to ${to}` : ''}`;
  if (!verdict)
    return `push-check has no verdict for ${base}${at} (${why ?? 'the guard could not read it'}). Run \`${check}\` first to see the state; a push stays the owner's word.`;
  if (verdict.verdict !== 'BLOCKED') return null;
  return `push-check says BLOCKED for ${base}${at}: ${verdict.reason}. Run \`${check}\` to see it; a push stays the owner's word.`;
}

/**
 * Reads the environment file (migrations.environmentFile, relative to the root). Tries `rotate` in order (the worktree
 * first, then mainTree, since the file is often gitignored and only lives in mainTree). Gives trimmed content or null.
 * @param {string[]} rotate
 * @param {string|null} environmentFile
 */
function readEnvironment(rotate, environmentFile) {
  if (!environmentFile) return null;
  for (const root of rotate.filter(Boolean)) {
    try {
      return fs.readFileSync(path.resolve(root, environmentFile), 'utf8').trim();
    } catch {
      // not here; try the next
    }
  }
  return null;
}

module.exports = {
  agentPackagesOf,
  assess,
  releaseCreateOf,
  knownPackageIn,
  npxDir,
  // The pattern match of push.allowBranches, for cli/ghWrite.mjs (`ravenseat pr` checks its batch branch the same way).
  allowedBranch,
  // PPM-1: the push argv parser, so lib/autoPush.js verifyPushArgs judges the background push with these same rules.
  pushTemplate,
  pushVerdictReason,
  AGENT_PUSH_REASON,
  AGENT_QUEUE_COMMANDS,
  internalScriptCopy,
  taskIdsOnBranch,
  taskOriginOn,
  readEnvironment,
  isCommand,
  isTrackAgent,
  isGuardedAgent,
  segments,
  TRACK_AGENT_TYPES,
};
