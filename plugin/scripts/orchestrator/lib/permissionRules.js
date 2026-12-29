// =============================================================
// permissionRules.js: the allow rules, ask rules and additional working folders Ravenseat keeps in the owner's
// .claude/settings.local.json, built from the Permission prompts switches (lib/settings/permissions.js).
//
// WHY (PERM-4, plans/orchestrator-permissions-2026-12-07.md sections 6, 7 layer C and 8): hand-written rules drift and
// grow broader than needed, and one allow that runs any code (Bash(*), node, npx) is a hole in manual mode and is
// dropped in auto mode anyway. So every rule comes from this one function, from a fixed allowlist per group, and
// nothing else writes them. Practice: allowlist, least privilege, fail closed, one pure function that is easy to test.
// Claude Code's own matcher enforces the rules; a guard's ask still beats an allow (deny > ask > allow), so overrides
// such as `ravenseat merge --force-red-gate` keep asking under `Bash(ravenseat merge *)`. That holds with
// approvals.ask off too: while queueWork is in force, the push guard asks for merge --allow-* / --force*, --by owner
// and --i-understand on a command these rules cover (PERM-12, owner answer on PERM-9; lib/approvalAsk.js queueWorkOn).
//
//   rulesFor({ switches, projectRoot, worktreeRoots, dataFolder, gates })
//     -> { allow: string[], ask: string[], additionalDirectories: string[] }, each list sorted and without duplicates,
//        each shell rule in both the Bash(...) and the PowerShell(...) form.
//     switches   the `permissions` block of the config ({ enabled, queueRead, queueWork, gitLocal, folders,
//                checkpoints, tests }); only `true` turns a group on, so a missing or odd value gives nothing
//     gates      { quick: [], full: [] } from queue.config.json (or one array of commands)
//   GROUPS       the fixed rule words per group (read only)
//   GROUP_ASKS   ask rules a group writes besides its allows (gitLocal: the fetch forms that run a program)
//   FORBIDDEN    command starts that never become an allow, whatever a group or a gate command says
//   safeAllow(rule)   true when an allow rule clears FORBIDDEN and lib/broadPermissions.js findBroad
//
// Pure except one check: a folder is only listed when it exists (fs.statSync), as the plan asks.
// Remove when: Claude Code ships a supported way for a plugin to declare narrow permissions with a user switch.
// Used by: (PERM-5 managed write, PERM-6 sync on `settings set`). Tested in: lib/__tests__/permissionRules.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findBroad, NET } = require('./broadPermissions.js');

/** Queue commands that only read. `decide` lists; its --apply asks through the guard. */
const QUEUE_READ = Object.freeze([
  'show', 'info', 'state', 'since', 'stats', 'cost', 'doctor', 'checks', 'explain', 'forecast', 'blockers', 'decide',
  'catalog', 'plan', 'pulse-check', 'machine', 'capacity', 'conflicts', 'deliveries', 'help', 'takeover', 'projects',
]);

/**
 * Whole rule bodies a group allows besides its words (PERM-QUEUE-1): what a queue takeover runs from commands that also
 * have a form that writes (mode full, external accept, resolutions --mark-logged, push-check --watch-ci, orchestrator
 * stop). No wildcard on the read forms, so a new flag asks until it is listed here, with one exception:
 * `resolutions --unlogged *`, since `wait` prints that line with the answered ids (RESOLUTIONS-ALLOW-1). A rule cannot
 * exclude a word, so `resolutions --unlogged --mark-logged <id>` passes with queueRead too; it only sets the logged mark
 * in the local queue. The plain `--mark-logged <id>` and `resolutions <id>` (one prefix covers both) need queueWork.
 * One more is not only a read: plain push-check can take a known default into the git baseline and clear a recorded CI
 * red that is green again (push-check.mjs). Kept out of GROUPS, which lib/approval/grants.js matches by the bare
 * command name.
 */
const EXACT = Object.freeze({
  queueRead: Object.freeze([
    'ravenseat mode', 'ravenseat external', 'ravenseat external --all', 'ravenseat resolutions',
    'ravenseat resolutions --unlogged', 'ravenseat resolutions --unlogged *', 'ravenseat push-check',
    'ravenseat push-check --json',
  ]),
  queueWork: Object.freeze(['ravenseat orchestrator pulse', 'ravenseat orchestrator pulse *', 'ravenseat resolutions *']),
});

/**
 * Queue commands that change only the local queue; every override (merge --force* / --allow-*, --by owner,
 * --i-understand) still asks, also with approvals.ask off (PERM-12: lib/approvalAsk.js reads this list).
 * PERM-12D (owner 15.12): approve, continue, wiring and set too. approve and continue with --by owner pass only on the
 * owner's latest chat line (lib/approvalAsk.js OWNER_ANSWER_COMMANDS), so the allow never runs them as the owner alone.
 * `limit` (spend and concurrency) gets no allow here: it passes only on the owner's line (approvalAsk LINE_ONLY).
 */
const QUEUE_WORK = Object.freeze([
  'add', 'edit', 'edit-many', 'fill', 'start', 'next', 'receive', 'merge', 'triage', 'gates', 'test', 'question',
  'resolve', 'block', 'unblock', 'park', 'pause', 'resume', 'rank', 'focus', 'finding', 'handover', 'prepare-track',
  'review-item', 'qa', 'wait', 'ask', 'relay', 'approve', 'continue', 'wiring', 'set',
]);

/**
 * Local git steps. `git branch` only in its list forms: no prefix here can cover `git branch -D`.
 * `git fetch` and `git fetch *` with a space, never `git fetch*`: that would also cover `git fetch-pack`, and
 * `--upload-pack=<program>` runs any program (PERM-4 review H1). The program options ask through GIT_LOCAL_ASK.
 * The strings are the rule bodies as Claude Code reads them (`*` is its wildcard).
 */
const GIT_LOCAL = Object.freeze([
  'git add *', 'git commit *', 'git worktree add *', 'git worktree list*', 'git worktree prune*', 'git fetch',
  'git fetch *', 'git branch', 'git branch --list', 'git branch --show-current',
]);

/**
 * Ask rules that come with gitLocal: the fetch forms that run a program of the caller's choice. An ask beats an
 * allow, so `git fetch *` stays narrow. git fetch has no one-letter form of --upload-pack, but git accepts any
 * unambiguous abbreviation of a long option (`--upl`, `--upload`, `--upload-p` all mean --upload-pack; `--u` and
 * `--up` are ambiguous and refused), so the ask matches from `--upl` on (PERM-4 review r2 H1). It also asks for any
 * other word holding `--upl`, which costs a prompt, never a hole.
 */
const GIT_LOCAL_ASK = Object.freeze(['git fetch *--upl*', 'git fetch-pack*']);

/**
 * The must-confirm steps of plan section 6 as ask rules (section 8). Plain `git push` is left to the push guard.
 * An ask rule that is a little broad costs one prompt, never a hole, so the force forms are matched generously.
 * Known limit (TEAM-KIT-1): `git -C <dir> reset --hard`, clean and branch -D match none of these. A rule for them needs a
 * `*` for the folder, and `*` matches any text, so `git -C * reset --hard*` would also ask for
 * `git -C <dir> log --grep "reset --hard"`. (`git -C <dir> worktree remove` is denied by lib/promptShape.js.)
 */
const CHECKPOINTS = Object.freeze([
  'git push --force*', 'git push -f*', 'git push * --force*', 'git push * -f*', 'git push * +*',
  'git reset --hard*', 'git reset * --hard*', 'git clean *', 'git branch -D *', 'git worktree remove *',
  'gh pr create', 'gh pr create *', 'gh pr merge', 'gh pr merge *', 'gh issue *', 'gh release *',
  'npm install', 'npm install *', 'npm i', 'npm i *', 'npm add *', 'npm update', 'npm update *',
  'taskkill *', 'Stop-Process *',
]);

/** The fixed words per group, for the board and the tests. A group writes these rules besides its EXACT bodies above. */
const GROUPS = Object.freeze({
  queueRead: QUEUE_READ,
  queueWork: QUEUE_WORK,
  gitLocal: GIT_LOCAL,
  checkpoints: CHECKPOINTS,
});

/** Ask rules a group writes besides its allows (keyed like GROUPS; checkpoints is all asks and lives in GROUPS). */
const GROUP_ASKS = Object.freeze({
  gitLocal: GIT_LOCAL_ASK,
});

/**
 * Command starts that never become an allow: anything that runs any code, publishes, deletes, changes the guards or
 * the settings, or reaches the network. Checked on the rule body, case-insensitively, as a whole first word or words.
 */
const FORBIDDEN = Object.freeze([
  '*', 'node', 'npx', 'env', 'bash', 'sh', 'pwsh', 'powershell', 'cmd', 'eval', 'sudo', 'rm', 'del', 'Remove-Item',
  'Invoke-Expression', 'iex', 'git fetch-pack', 'git upload-pack', 'git push', 'git checkout', 'git reset', 'git clean', 'git restore', 'git stash',
  'git rebase', 'git filter-branch', 'git filter-repo', 'git branch -D', 'git branch -d', 'git branch --delete',
  'git worktree remove', 'gh', 'npm install', 'npm i', 'npm add', 'npm update', 'npm ci', 'npm exec', 'npm x',
  'taskkill', 'Stop-Process', 'kill',
  ...['heavy', 'run', 'settings', 'guards', 'helpers', 'unlock', 'share', 'backup', 'cloud', 'update', 'tidy'].flatMap((w) => [
    `ravenseat ${w}`,
    w,
  ]),
  ...NET,
]);

const forms = (body) => [`Bash(${body})`, `PowerShell(${body})`];

/** The rule body inside Bash(...) or PowerShell(...), or null for another kind of rule. */
const bodyOf = (rule) => {
  const m = /^(?:Bash|PowerShell)\((.*)\)$/s.exec(String(rule));
  return m ? m[1].trim() : null;
};

/** Does the body start with this forbidden word or words (whole words, any case)? */
const startsWithWord = (body, word) => {
  const b = body.toLowerCase();
  const w = word.toLowerCase();
  return b === w || b.startsWith(`${w} `) || b.startsWith(`${w}*`) || b.startsWith(`${w}:`) || (w === '*' && b.startsWith('*'));
};

/** A body that starts with an environment assignment (`NODE_OPTIONS=... cmd`): refused, the assignment can make any
 *  command run other code, and it hides the command word from FORBIDDEN (RV-SMALL, review C4). */
const ENV_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * The body with its first word reduced to the command name: a path to the program (/usr/bin/node, C:/tools/node.exe,
 * ./node) becomes `node`, so FORBIDDEN cannot be passed by naming the interpreter by its path (RV-SMALL, review C4).
 */
const commandForm = (body) => {
  // A quoted first word (a path with spaces), also after PowerShell's call operator `& "C:/Program Files/..."`.
  const m = /^(?:&\s*)?(?:"([^"]*)"|'([^']*)'|(\S+))(.*)$/s.exec(body);
  if (!m) return body;
  const first = m[1] ?? m[2] ?? m[3];
  if (!/[\\/]/.test(first) && first === m[3]) return body;
  const word = first
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:exe|cmd|bat|com|ps1)$/i, '');
  return word ? `${word}${m[4]}` : body;
};

/** True when an allow rule clears FORBIDDEN and findBroad. A rule that is not a shell rule never passes here. */
function safeAllow(rule) {
  const body = bodyOf(rule);
  if (body == null || body === '') return false;
  if (ENV_PREFIX.test(body)) return false;
  const cmd = commandForm(body);
  if (FORBIDDEN.some((w) => startsWithWord(body, w) || startsWithWord(cmd, w))) return false;
  // findBroad reads Bash(...) rules; the PowerShell form is checked through its Bash twin.
  const asBash = `Bash(${body})`;
  return findBroad(JSON.stringify({ permissions: { allow: [asBash, rule] } })).length === 0;
}

/**
 * A gate command as an exact rule body, or null. Exact means no wildcard and nothing a shell reads as a second
 * command, a substitution or a redirect, so the allow never covers more than the configured command.
 */
function gateBody(command) {
  if (typeof command !== 'string') return null;
  const c = command.trim().replace(/\s+/g, ' ');
  if (!c || c.length > 200) return null;
  if (!/^[A-Za-z0-9 ._/:=@+,-]+$/.test(c)) return null; // no * ; & | $ ` ( ) < > quotes, backslash or newline
  if (ENV_PREFIX.test(c)) return null; // VAR=val before the command (RV-SMALL)
  if (/^npx(?: |$)/i.test(commandForm(c))) return null; // also /usr/local/bin/npx
  return c;
}

const gateCommands = (gates) => {
  if (Array.isArray(gates)) return gates;
  if (!gates || typeof gates !== 'object') return [];
  return [...(Array.isArray(gates.quick) ? gates.quick : []), ...(Array.isArray(gates.full) ? gates.full : [])];
};

const winFs = process.platform === 'win32';
const norm = (p) => {
  let r = path.resolve(p);
  try {
    r = fs.realpathSync.native(r);
  } catch {
    /* a missing folder is dropped by the caller anyway */
  }
  if (path.parse(r).root !== r) r = r.replace(/[\\/]+$/, '');
  return winFs ? r.toLowerCase() : r;
};

/** Is `inner` the same folder as `outer` or inside it? */
const within = (inner, outer) => {
  const rel = path.relative(outer, inner);
  // `..` alone or `..` then a separator is outside; a child folder named like `..data` is inside (review L1).
  const up = rel === '..' || rel.startsWith(`..${path.sep}`);
  return rel === '' || (!up && !path.isAbsolute(rel));
};

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The folders that may become working folders: they exist, lie outside the project, and are not a drive root, the
 * home folder or a folder that holds the project or the home folder (that would grant far more than the queue needs).
 * A relative path is read against the project root, so it is inside the project and gives nothing.
 */
function foldersFor(projectRoot, candidates) {
  if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot) || !isDir(projectRoot)) return [];
  const project = norm(projectRoot);
  const home = norm(os.homedir());
  const out = [];
  for (const c of candidates) {
    if (typeof c !== 'string' || !c.trim() || c.includes('\0')) continue;
    const abs = path.resolve(projectRoot, c.trim());
    if (!isDir(abs)) continue;
    const n = norm(abs);
    if (path.parse(n).root === n) continue; // a drive or file system root
    if (within(n, project) || within(project, n)) continue;
    if (within(home, n)) continue; // the home folder or one that holds it
    out.push(path.resolve(abs));
  }
  return out;
}

const sorted = (list) => [...new Set(list)].sort();

/**
 * The rules for these switches.
 * @param {{ switches?: Record<string, unknown>, projectRoot?: string, worktreeRoots?: string[], dataFolder?: string,
 *   gates?: { quick?: string[], full?: string[] } | string[] }} input
 * @returns {{ allow: string[], ask: string[], additionalDirectories: string[] }}
 */
function rulesFor({ switches, projectRoot, worktreeRoots, dataFolder, gates } = {}) {
  const on = (key) => !!switches && typeof switches === 'object' && switches[key] === true;
  const allow = [];
  const ask = [];
  let additionalDirectories = [];
  if (!on('enabled')) return { allow, ask, additionalDirectories };

  if (on('queueRead')) for (const sub of QUEUE_READ) allow.push(...forms(`ravenseat ${sub}`), ...forms(`ravenseat ${sub} *`));
  if (on('queueWork')) for (const sub of QUEUE_WORK) allow.push(...forms(`ravenseat ${sub}`), ...forms(`ravenseat ${sub} *`));
  for (const [group, bodies] of Object.entries(EXACT)) if (on(group)) for (const body of bodies) allow.push(...forms(body));
  if (on('gitLocal')) {
    for (const body of GIT_LOCAL) allow.push(...forms(body));
    for (const body of GIT_LOCAL_ASK) ask.push(...forms(body));
  }
  if (on('tests'))
    for (const cmd of gateCommands(gates)) {
      const body = gateBody(cmd);
      if (body) allow.push(...forms(body));
    }
  if (on('checkpoints')) for (const body of CHECKPOINTS) ask.push(...forms(body));
  if (on('folders')) {
    const roots = Array.isArray(worktreeRoots) ? worktreeRoots : [];
    additionalDirectories = foldersFor(projectRoot, [...roots, ...(dataFolder != null ? [dataFolder] : [])]);
  }

  // Last line of defense: an allow that is forbidden or broad never leaves this function, whatever a list above says.
  return { allow: sorted(allow.filter(safeAllow)), ask: sorted(ask), additionalDirectories: sorted(additionalDirectories) };
}

module.exports = { rulesFor, safeAllow, GROUPS, GROUP_ASKS, FORBIDDEN };
