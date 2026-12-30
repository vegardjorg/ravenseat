// =============================================================
// mergeGuard.js: the guard check merge-track.mjs runs BEFORE a track branch is merged (hardening against prompt
// injection).
//
// WHY: a track can change hooks, settings, agent definitions, orchestrator scripts, the queue config and CI. A hook in
// .claude/settings.json runs with the owner's full rights in the orchestrator session the next time it starts. If the
// track has read hostile text (a PDF, a web page, another agent's report) and followed an instruction in it, that must
// not slip silently through the merge. The guard lives here because Claude Code has no sandbox on Windows.
//
// The rule:
//   - STOP: the diff touches a protected path (config().protectedPaths) that is not in the task's owned_files or
//     shared_patch. `--allow-guard` overrides; merge-track.mjs logs it in the time log (event "guard-overridden").
//     SEC-EASE-2: only on the stop floor (inStopFloor); any other protected path is a WARNING (mergeGuard.stopAll true
//     restores the stop on every protected path). A custom helper's agent file (withPaths extra) stops as the floor does.
//   - WARNING: other files outside owned_files + shared_patch (ownership drift). Migrations in the task's migr_block
//     count as owned. If the task has no ownership at all, no drift warning: nothing was promised, so nothing drifted.
//     Those files come back as `unlisted`, so a queue task without owned_files still shows what its merge changes.
//   - OWN-2: a test file the branch ADDS (status A only) that matches NEW_TEST_FILES (fixed, no setting: a file directly
//     in a __tests__ folder named *.test.ts, .js or .mjs) counts as owned, listed in `autoOwned`, when the task owns at
//     least one non-test file. Never on the floor (CORE_PROTECTED, .claude/), and only after the protected path and
//     migration rules: those still stop or warn first. A changed, renamed or copied test file still drifts. The other
//     checks (secretScan, hermeticEnv, testWeakening) read the diff, not the ownership, so they still run on it.
//     The rule is autoOwnsNewTest, shared with the review package's drift count (scopeNotes.js driftFacts). A new test
//     file in a folder another active task still claims stops the merge (foreignOwners reads every path of the diff).
//   - Ownership ending with "/" covers the whole folder; otherwise the path must be equal.
//   - Rename and copy count both paths: moving a file INTO .claude/ is as dangerous as writing it there, and moving
//     .claude/settings.json OUT deletes it.
//
// Protected path entries (protectedPaths in queue.config.json, see STANDARD in queueConfig.js):
//   "folder/"      the folder and everything under it (from the root)
//   "dir/file"     exactly that path (from the root)
//   "name"         (no slash) a file with that name in ANY folder, e.g. package.json: npm runs lifecycle scripts
//                  (postinstall …) from every package.json.
//   "glob"         an entry with * or ?: without a slash it is matched against the file name in ANY folder
//                  ("vitest.config.*", "tsconfig*.json"); with a slash against the whole path from the root, where
//                  "**/" is any folders (also none). "*" and "?" never cross a "/".
// Case does NOT matter for the protected check (M3 in plans/review-2026-11-02.md): on Windows and macOS (and with
// core.ignorecase) ".CLAUDE/settings.json" is checked out into the same folder as ".claude/", so a guard that only
// knew the lower-case spelling could be walked around. Over-matching on a case-sensitive system costs one guard stop.
// Paths under node_modules/ are never protected (they are links, not committed).
//
// Pure logic without I/O; merge-track.mjs fetches the diff (git diff --name-status -M) and the task (queue.json).
// Test: lib/__tests__/mergeGuard.test.ts.
// =============================================================

/** Common form of a path: forward slashes, no leading ./ */
function norm(p) {
  return String(p || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '');
}

/** The settings files and folders of the shipped clients that `keep` takes (clients/table.js `settingsPaths`). */
function settingsPathsOf(keep) {
  const { CLIENTS, SHIPPED = CLIENTS } = require('./clients/table.js');
  return Object.values(SHIPPED)
    .filter(keep)
    .flatMap((c) => c.settingsPaths ?? []);
}

/** The same of the agents the user added in queue.config.json, as the config is now. They stop like AGENT_STEER below. */
const ownSettingsPaths = () => Object.values(require('./clients/table.js').ownClients?.() ?? {}).flatMap((c) => c.settingsPaths);

// The floor: the files that carry the switches and the rules. Always protected, also when a project replaces or empties
// protectedPaths; otherwise a track could turn the guards off through the config it delivers. --allow-guard still works
// per merge, with the diff in front of the owner.
const CORE_PROTECTED = [
  '.claude/',
  '**/.claude/',
  '.claude-plugin/',
  '.githooks/',
  '.husky/',
  'lefthook.yml',
  '.lefthook.yml',
  'lefthook-local.yml',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'CLAUDE.queue.md',
  'queue.config.json',
  'settings.queue.json',
  'scripts/orchestrator/',
  ...settingsPathsOf((c) => c.onFloor === true), // GEMINI.md and .gemini/ of Antigravity
  '.ravenseat/', // HOOKS-1: user hooks (.ravenseat/hooks/) run as the owner; no track may plant or change one
];

// SEC-EASE-2 (owner 17.12, Q-SEC-EASE): the merge STOPS only for the stop floor: CORE_PROTECTED (.claude/, CLAUDE.md,
// the git hook files, the queue config and scripts) plus MERGE_STOP_EXTRA (CI workflows and actions, package manager
// configs: they can send secrets or packages off the machine or run code at install). The extras stop whether or not the project's protectedPaths lists them. The
// other agent tools' instruction files (AGENT_STEER below) stop too while the project's list holds them. Every
// other protected path the task does not own merges with a WARNING line (guardWarned). mergeGuard.stopAll true in
// queue.config.json restores the old stop on every protected path. A dependency file still stops while dependencyFiles
// is "stop" (its own setting).
// Review M2: the other package managers' config files (.yarnrc, .yarnrc.yml, bunfig.toml: registry and token settings;
// .pnpmfile.cjs: code that runs at install) and .github/actions/ (local actions the workflows run) stop the same way.
const MERGE_STOP_EXTRA = Object.freeze([
  '.github/workflows/',
  '.github/actions/',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pnpmfile.cjs',
  'bunfig.toml',
  // Review round 2 M1 (close the class): every file that sets what runs on a git event, in each form its tool reads.
  // CORE_PROTECTED names lefthook.yml, .lefthook.yml and lefthook-local.yml; the globs take every other extension.
  // simple-git-hooks in package.json stays with the dependency file rule (dependencyFiles).
  '.pre-commit-config.yaml',
  '.pre-commit-config.yml',
  'lefthook.*',
  '.lefthook.*',
  'lefthook-local.*',
  '.lefthook-local.*',
  '.config/lefthook.*',
  '.config/lefthook-local.*',
  '.simple-git-hooks.*',
  'simple-git-hooks.*',
  // SEC-EASE-2B (delta review): the rest of the hook tools lib/gitSurfaceBaseline.js MANAGERS names, in each form:
  // lefthook's script folders, husky v4 (its rc files and husky.config.js; .husky/ is in CORE_PROTECTED), overcommit
  // and CaptainHook. A "husky" key in package.json stays with the dependency file rule.
  '.lefthook/',
  '.lefthook-local/',
  '.huskyrc',
  '.huskyrc.*',
  'husky.config.*',
  '.overcommit.yml',
  'captainhook.json',
]);

// The CLAUDE.md and .claude/ of other agent tools (TTM-3 defaults): instruction files and configs that steer an agent
// or start a program in its next session (.mcp.json starts MCP servers in Claude Code). They stop like the floor while
// they are in the project's protectedPaths; a project that removed them on purpose (EX-S5: its product is AGENTS.md
// files) gets neither stop nor warning, as before.
const AGENT_STEER = Object.freeze([
  'AGENTS.md',
  '.agents/',
  '**/.agents/',
  '.cursor/',
  '**/.cursor/',
  ...settingsPathsOf((c) => c.onFloor !== true), // .codex/ of Codex
  '.github/copilot-instructions.md',
  '.mcp.json',
]);

/** Is the path on the merge stop floor (CORE_PROTECTED or MERGE_STOP_EXTRA)? A protected path there always stops. */
function inStopFloor(p) {
  return inList(p, [...CORE_PROTECTED, ...MERGE_STOP_EXTRA]);
}

/** Protected paths that only warn (mergeGuard.warnOnly): test folders. The floor (CORE_PROTECTED) still stops. */
const WARN_ONLY = Object.freeze(['**/__tests__/']);

function defaultProtected() {
  return require('./queueConfig.js').STANDARD.protectedPaths;
}

/** True for a path in the floor (CORE_PROTECTED), compared as the guard compares: normalised, without case. */
function inFloor(p) {
  const n = norm(p).toLowerCase();
  return CORE_PROTECTED.some((c) => c.toLowerCase() === n);
}

/**
 * The project's protectedPaths read into one list (plans/innstillinger-vurdering-2026-11-12.md, step 8). Two forms:
 *   - a list: it replaces the defaults, as before (the floor still holds in isProtected);
 *   - { add: [...], remove: [...] }: the defaults, plus add, minus remove. remove never takes a floor path out (it stays
 *     in the list), and a path in both add and remove is removed (the owner asked for it out).
 * Anything else (a remove that is no list, an unknown key, a value that is no list) is invalid: the defaults are used,
 * the stronger reading, and `ravenseat doctor` names it.
 * Returns { list, invalid, removed, floorKept, notDefault }: the paths remove took out, the floor paths it could not take
 * out and the remove entries that are no default path (so nothing was removed). Compared without case.
 * @param {unknown} value the protectedPaths value from queue.config.json (undefined = the defaults)
 * @param {string[]} [defaults] STANDARD.protectedPaths
 */
function resolveProtectedPaths(value, defaults = defaultProtected()) {
  const none = { removed: [], floorKept: [], notDefault: [] };
  if (value === undefined) return { list: [...defaults], invalid: false, ...none };
  if (Array.isArray(value)) return { list: [...value], invalid: false, ...none };
  const isList = (v) => v === undefined || (Array.isArray(v) && v.every((p) => typeof p === 'string'));
  const keys = value !== null && typeof value === 'object' ? Object.keys(value).filter((k) => !k.startsWith('_')) : null;
  if (!keys || keys.some((k) => k !== 'add' && k !== 'remove') || !isList(value.add) || !isList(value.remove))
    return { list: [...defaults], invalid: true, ...none };
  const key = (p) => norm(p).toLowerCase();
  const defaultKeys = new Set(defaults.map(key));
  const removed = [];
  const floorKept = [];
  const notDefault = [];
  const drop = new Set();
  for (const p of value.remove ?? []) {
    const k = key(p);
    if (!k) continue;
    if (inFloor(p)) floorKept.push(p);
    else {
      drop.add(k);
      if (defaultKeys.has(k)) removed.push(p);
      else notDefault.push(p);
    }
  }
  const list = [];
  const seen = new Set();
  for (const p of [...defaults, ...(value.add ?? [])]) {
    const k = key(p);
    // Seen is exact (the defaults hold both Justfile and justfile); drop is without case, as the guard compares.
    if (!k || drop.has(k) || seen.has(norm(p))) continue;
    seen.add(norm(p));
    list.push(p);
  }
  return { list, invalid: false, removed, floorKept, notDefault };
}

/**
 * The protected paths plus extra exact paths (the custom helpers' agent files, queueHelpers.customPaths). `base`
 * undefined = the defaults. The extra paths are protected even when the project emptied or changed the list.
 * BM-HELPER-RED-1 (owner 17.12: restore the hard stop): the extra paths also STOP the merge like the stop floor, also
 * outside it (a rewritten helper agent file steers every later review). The list carries them in a non-enumerable
 * `hardPaths` property, so merge-track.mjs and the batch (cli/merge.mjs), which both build their list here, stop alike.
 * @param {string[]|undefined} base
 * @param {string[]} extra
 */
function withPaths(base, extra = []) {
  const out = [...(Array.isArray(base) ? base : defaultProtected())];
  const hard = [];
  for (const p of extra ?? []) {
    const n = norm(p);
    if (!n) continue;
    if (!out.map(norm).includes(n)) out.push(n);
    if (!hard.includes(n)) hard.push(n);
  }
  Object.defineProperty(out, HARD_PATHS, { value: Object.freeze(hard), enumerable: false });
  return out;
}

/** The property withPaths sets on its list: the extra exact paths that always stop (BM-HELPER-RED-1). */
const HARD_PATHS = 'hardPaths';

/** Is `p` one of the list's hard extra paths (withPaths), compared as the guard compares: normalised, without case? */
function inHardPaths(p, protectedPaths) {
  const hard = Array.isArray(protectedPaths?.[HARD_PATHS]) ? protectedPaths[HARD_PATHS] : [];
  const n = norm(p).toLowerCase();
  return hard.some((h) => norm(h).toLowerCase() === n);
}

/**
 * Does a glob pattern match the path? "*" = any characters except "/", "?" = one such character, "**" before a "/" =
 * any folders (also none). A pattern without a slash is matched against the file name only; one ending in "/" covers the folder.
 * @param {string} pattern
 * @param {string} p a normalised path (forward slashes)
 * @param {{ ignoreCase?: boolean }} [o] ignoreCase: compare without regard to case (the protected check does)
 */
function globMatch(pattern, p, o = {}) {
  let g = norm(pattern);
  if (!g) return false;
  const s = norm(p);
  if (g.endsWith('/')) g += '**';
  const subject = g.includes('/') ? s : s.split('/').pop();
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        r += '(?:.*/)?';
        i++;
      } else r += '.*';
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${r}$`, o.ignoreCase ? 'i' : '').test(subject);
}

/**
 * Is the path protected?
 * @param {string} p
 * @param {string[]} [protectedPaths] default STANDARD.protectedPaths; CORE_PROTECTED always counts on top
 */
function isProtected(p, protectedPaths = defaultProtected()) {
  return inList(p, [...CORE_PROTECTED, ...(protectedPaths || [])]);
}

/**
 * Does a path match an entry in a path list, with the protectedPaths rules ("folder/", "dir/file", a bare name in any
 * folder, a glob)? No floor added. Also used for the hotspots (lib/hotspots.js).
 */
function inList(p, list) {
  // Compared in lower case (see the top of the file): .CLAUDE/ is .claude/ on Windows and macOS.
  const s = norm(p).toLowerCase();
  if (s.startsWith('node_modules/') || s.includes('/node_modules/')) return false;
  const name = s.split('/').pop();
  return (list || []).map((b) => norm(b).toLowerCase()).some((b) => {
    if (!b) return false;
    if (/[*?]/.test(b)) return globMatch(b, s, { ignoreCase: true });
    if (b.endsWith('/')) return s.startsWith(b);
    if (!b.includes('/')) return name === b;
    return s === b;
  });
}

/** Does one ownership entry cover the path? "folder/" covers subfolders, otherwise exactly equal. */
function covers(owner, p) {
  const e = norm(owner);
  if (!e) return false;
  return e.endsWith('/') ? p.startsWith(e) : p === e;
}

/**
 * Does the migration block ("3600–3609", or "20260926002840–2849" with a shortened end) cover the migration file?
 * The file must lie directly in migrations.folder, and its name must match migrations.filePattern (group 1 = the
 * number). A shortened end replaces the last digits of the start.
 * @param {string} p
 * @param {string|null} migrBlock
 * @param {{ folder?: string|null, filePattern?: string }|null} [migrations]
 */
function migrCovered(p, migrBlock, migrations) {
  if (!migrBlock || !migrations?.folder) return false;
  const s = norm(p);
  const folder = norm(migrations.folder).replace(/\/+$/, '');
  if (!s.startsWith(`${folder}/`)) return false;
  const file = s.slice(folder.length + 1);
  if (file.includes('/')) return false;
  let m;
  try {
    m = file.match(new RegExp(migrations.filePattern || '^(\\d+)_'));
  } catch {
    return false;
  }
  if (!m || !/^\d+$/.test(m[1] ?? '')) return false;
  const pieces = String(migrBlock)
    .split(/\s*[–—-]\s*/)
    .map((d) => d.trim())
    .filter(Boolean);
  if (pieces.length === 0 || !pieces.every((d) => /^\d+$/.test(d))) return false;
  const from = pieces[0];
  let to = pieces[1] ?? from;
  if (to.length < from.length) to = from.slice(0, from.length - to.length) + to;
  const n = m[1];
  if (n.length !== from.length) return false;
  return BigInt(n) >= BigInt(from) && BigInt(n) <= BigInt(to);
}

/**
 * A path as git prints it with core.quotepath on (its default): "\".claude/skills/\\303\\270/SKILL.md\"", with C escapes
 * and octal bytes, gives the path itself (".claude/skills/ø/SKILL.md"). A path without quotes is returned as it is.
 * The guard must see the real path: a quoted one does not match `.claude/` or `CLAUDE.md` (review 2026-11-11, S1).
 */
function unquoteGitPath(p) {
  const s = String(p ?? '');
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return s;
  const named = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const body = s.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
    } else if (body[i + 1] in named) {
      bytes.push(named[body[i + 1]]);
      i += 1;
    } else bytes.push(92);
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Parse the output of `git diff --name-status -M`. Each line: "M\tpath", "R100\told\tnew", "C075\tfrom\tto".
 * With `-z` (what merge-track.mjs uses) the fields are NUL separated instead, "M\0path\0R100\0old\0new\0", and no path
 * is quoted. Without `-z` a path git quoted (core.quotepath) is unquoted first.
 * Returns [{ status: 'M'|'A'|'D'|'R'|'C'|…, paths: [..] }].
 * @param {string} text
 */
function readDiff(text) {
  const s = String(text || '');
  if (s.includes('\0')) {
    const fields = s.split('\0');
    const out = [];
    for (let i = 0; i < fields.length; ) {
      const code = fields[i].trim();
      i++;
      if (!code) continue;
      // A rename or a copy has two paths, every other status one.
      const n = /^[RC]/.test(code) ? 2 : 1;
      const paths = fields.slice(i, i + n).map(norm).filter(Boolean);
      i += n;
      if (paths.length) out.push({ status: code.charAt(0), paths });
    }
    return out;
  }
  return s
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const [code, ...paths] = l.split('\t');
      return { status: code.trim().charAt(0), paths: paths.map((p) => norm(unquoteGitPath(p))).filter(Boolean) };
    })
    .filter((e) => e.paths.length > 0);
}

/**
 * The task id from a queue branch: "queue/A-1" and "origin/queue/A-1" give "A-1"; other branches give null.
 * @param {string} branch
 * @param {string} [branchPrefix] config().branchPrefix, default "queue/"
 */
function taskIdFromBranch(branch, branchPrefix = 'queue/') {
  const prefix = String(branchPrefix || '');
  if (!prefix) return null;
  const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = String(branch || '').match(new RegExp(`(?:^|/)${esc}([^/]+)$`));
  return m ? m[1] : null;
}

/** The migration folders of the usual tools, at any depth: a project with no migration flow configured has them too. */
const MIGRATION_PATH = /(^|\/)(migrations|db\/migrate|alembic\/versions|drizzle|flyway|liquibase)\/|(^|\/)prisma\/schema\.prisma$/i;

/** Is the path a migration file, in a usual folder or in config().migrations.folder? */
function isMigrationPath(p, migrations = null) {
  const path = norm(p);
  if (MIGRATION_PATH.test(path)) return true;
  const folder = migrations?.folder ? norm(migrations.folder).replace(/\/+$/, '') : '';
  return Boolean(folder) && path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
}

// Dependency files: protected by default, but a task adding a library is ordinary work. dependencyFiles "warn" lets them
// through with a warning. Only these names, and only when the floor does not cover the path.
const DEPENDENCY_FILES = ['package.json', 'package-lock.json', 'pyproject.toml', 'cargo.toml', 'go.mod', 'gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json',
  'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'poetry.lock', 'uv.lock', 'pipfile.lock',
  'cargo.lock', 'go.sum', 'gemfile.lock', 'composer.lock'];
const isDependencyName = (name) => DEPENDENCY_FILES.includes(name) || /^requirements.*\.txt$/.test(name);
const isDependencyFile = (p) => isDependencyName(norm(p).toLowerCase().split('/').pop()) && !isProtected(p, []);

/** A folder segment that marks a test folder: an ownership entry under one is a test entry (OWN-2). */
const TEST_FOLDER = /(^|\/)(__tests__|tests?)\//i;

/**
 * OWN-2: the patterns for an added test file that counts as owned (globMatch rules). Fixed, not a setting (owner 14.12,
 * OWN-2-Q-ROWS): the allowance only turns a drift warning into a note, so it needs no switch.
 */
const NEW_TEST_FILES = Object.freeze(['**/__tests__/*.test.ts', '**/__tests__/*.test.js', '**/__tests__/*.test.mjs']);

/** Is an ownership entry a test entry: under a test folder, or a match for the test file patterns? */
function isTestEntry(e, patterns) {
  return TEST_FOLDER.test(norm(e)) || inList(e, patterns);
}

/** The patterns in use: a list that is no list of strings gives no allowance (the file drifts as before). */
const testPatterns = (newTestFiles) =>
  Array.isArray(newTestFiles) && newTestFiles.every((x) => typeof x === 'string') ? newTestFiles : [];

/**
 * OWN-2: does an ADDED file (the caller checks the status) count as owned by a task with these owned_files? It matches
 * the patterns, is off the floor, and the task owns at least one non-test entry. The one rule for the merge guard
 * (assessGuard autoOwned) and the review package's drift count (scopeNotes.js driftFacts), so the two agree.
 * Anywhere in the repo on purpose (owner 14.12, OWN-2-Q-ROWS): this repo keeps its tests in a parallel tests/ tree, so
 * "near an owned file" would miss them, and the allowance only turns a drift warning into a NOTE. A new test file in a
 * folder another active task still claims stops the merge (foreignOwners reads every path of the diff, owned or not).
 */
function autoOwnsNewTest(p, ownedFiles, newTestFiles = NEW_TEST_FILES) {
  const patterns = testPatterns(newTestFiles);
  if (!patterns.length || isProtected(p, []) || !inList(norm(p), patterns)) return false;
  return (ownedFiles || []).map(norm).filter(Boolean).some((e) => !isTestEntry(e, patterns));
}

/**
 * Assess a diff against the task's ownership.
 * @param {{ changes: { status: string, paths: string[] }[], ownedFiles?: string[], sharedPatch?: string[],
 *           migrBlock?: string | null, migrations?: { folder?: string|null, filePattern?: string } | null,
 *           protectedPaths?: string[], allowGuard?: boolean, dependencyFiles?: string, mode?: string }} input
 *   mode: config().mergeGuard.mode. "stop" (default) stops on every protected path; "warn" puts a protected path outside
 *   the floor in guardWarned instead (a warning, no stop). Friction: the stop needs --allow-guard per merge; warn is the
 *   off switch, a weakened guard doctor names. The floor (CORE_PROTECTED) and the migration rule stop in both modes: the
 *   floor carries the switches themselves, so a track can never merge a change to them on a warning.
 *   SEC-EASE-2: under "stop" only the stop floor (inStopFloor: CORE_PROTECTED plus .github/workflows/ and .npmrc) and a
 *   dependency file (dependencyFiles not "warn") stop; any other protected path goes in guardWarned. stopAll
 *   (config().mergeGuard.stopAll === true) restores the stop on every protected path.
 *   newTestFiles: the OWN-2 patterns (default NEW_TEST_FILES; the parameter is for tests). An added file (status A) that matches, is off the floor and would otherwise drift goes in autoOwned when the
 *   task's owned_files hold at least one non-test entry (isTestEntry). A task that owns only tests gets no allowance.
 * @returns {{ violations: { path: string, reason: string }[], drift: string[], unlisted: string[], warned: string[],
 *   guardWarned: { path: string, reason: string }[], eased: string[], autoOwned: string[], stop: boolean, overridden: boolean }}
 *   eased: the guardWarned paths that warn only because of SEC-EASE-2 (stopAll true would stop them; not warnOnly, not
 *   mode "warn"), plus (cicd-RV95) a dependency file under dependencyFiles "warn" and a path only a config-widened
 *   warnOnly pattern softens (the default WARN_ONLY test folders stay out). The batch plan (lib/batchMerge.js guardStopText) sends such a task solo (SAFETY-ALWAYS-ON-1).
 */
function assessGuard({
  changes,
  ownedFiles = [],
  sharedPatch = [],
  migrBlock = null,
  migrations = null,
  protectedPaths = defaultProtected(),
  allowGuard = false,
  dependencyFiles = 'stop',
  mode = 'stop',
  stopAll = false,
  warnOnly = WARN_ONLY,
  newTestFiles = NEW_TEST_FILES,
}) {
  const owned = [...(ownedFiles || []), ...(sharedPatch || [])].map(norm).filter(Boolean);
  const hasOwnership = owned.length > 0 || Boolean(migrBlock);
  const isOwned = (p) => owned.some((e) => covers(e, p)) || migrCovered(p, migrBlock, migrations);
  // OWN-2: the one rule in autoOwnsNewTest, for an added file only.
  const isNewTest = (e, p) => e.status === 'A' && e.paths.length === 1 && autoOwnsNewTest(p, ownedFiles, newTestFiles);

  const violations = [];
  const drift = [];
  const unlisted = [];
  const warned = [];
  const guardWarned = [];
  const eased = [];
  const autoOwned = [];
  const seen = new Set();
  for (const e of changes || []) {
    const move = (e.status === 'R' || e.status === 'C') && e.paths.length === 2;
    e.paths.forEach((raw, i) => {
      const p = norm(raw);
      // On a copy the source is not changed; only the target counts.
      if (e.status === 'C' && i === 0) return;
      if (seen.has(p)) return;
      seen.add(p);
      if (require('./worktreeSetup.js').isCopiedFile(p)) { violations.push({ path: p, reason: 'a worktree.copyFiles file (a local secret copy); it is never committed' }); return; }
      if (isOwned(p)) return;
      if (dependencyFiles === 'warn' && isProtected(p, protectedPaths) && isDependencyFile(p)) {
        warned.push(p);
        // cicd-RV95 (BM-RV12-RED-1 security L1): a dependency file the config eases to a warning goes solo as well.
        if (mode !== 'warn') eased.push(p);
      } else if (isProtected(p, protectedPaths) || inStopFloor(p)) {
        let reason = "protected path, not in the task's owned_files/shared_patch";
        if (move && e.status === 'R')
          reason += i === 1 ? ` (renamed from ${e.paths[0]})` : ` (renamed to ${e.paths[1]})`;
        // REVIEW-PILE 11.12: a test file under a protected folder (warnOnly, default **/__tests__/) is a warning, not a
        // stop: in this repo the whole product is protected, and a track that had to touch one test stopped at merge.
        // SEC-EASE-2: off the stop floor every protected path warns, unless stopAll (mergeGuard.stopAll) or a dependency
        // file under dependencyFiles "stop". Under mode "warn" only the stop floor stops: the agent files and dependency
        // files warn there as they did before SEC-EASE-2 (review L1).
        // BM-HELPER-RED-1: a custom helper's agent file (withPaths' hard extra paths) stops as the floor does.
        const hard =
          inStopFloor(p) ||
          inHardPaths(p, protectedPaths) ||
          (mode !== 'warn' &&
            ((inList(p, [...AGENT_STEER, ...ownSettingsPaths()]) && isProtected(p, protectedPaths)) || (dependencyFiles !== 'warn' && isDependencyFile(p))));
        const soft = !hard && (mode === 'warn' || !stopAll || inList(p, warnOnly || []));
        if (soft && !stopAll && mode !== 'warn' && !inList(p, warnOnly || [])) {
          reason += ', outside the merge stop floor: a warning (mergeGuard.stopAll true makes it a stop)';
          // BM-RV12-RED-1: a warning only SEC-EASE-2 made (stopAll would stop it). The batch plan sends such a task solo.
          eased.push(p);
        } else if (soft && mode !== 'warn' && inList(p, warnOnly || []) && !inList(p, WARN_ONLY)) {
          // cicd-RV95 (BM-RV12-RED-1 security L1): a path only a config-widened mergeGuard.warnOnly pattern softens (not
          // the default test folders) is eased too, so a broad pattern cannot carry protected paths into a batch.
          eased.push(p);
        }
        (soft ? guardWarned : violations).push({ path: p, reason });
      } else if (!migrBlock && (protectedPaths || []).length > 0 && isMigrationPath(p, migrations)) {
        // A migration changes a database, so it never goes in with an ordinary task. An empty list turns the guard off.
        violations.push({ path: p, reason: 'migration file, and the task has no migration block and does not own it' });
      } else if (isNewTest(e, p)) autoOwned.push(p);
      else (hasOwnership ? drift : unlisted).push(p);
    });
  }
  return {
    violations,
    drift,
    unlisted,
    warned,
    guardWarned,
    eased,
    autoOwned,
    stop: violations.length > 0 && !allowGuard,
    overridden: violations.length > 0 && Boolean(allowGuard),
  };
}

/**
 * What merge-track.mjs said for the owner, from its output: the warnings and notes with their indented file lines.
 * ravenseat merge shows only these from a green merge step; the rest of the step's output goes to the log.
 */
function ownerNotes(out) {
  const notes = [];
  let inNote = false;
  for (const line of String(out ?? '').split(/\r?\n/)) {
    if (/^(WARNING (ownership|dependency file|protected path|your hook)|NOTE )/.test(line)) {
      notes.push(line);
      inNote = true;
    } else if (inNote && line.startsWith('  ')) notes.push(line);
    else inNote = false;
  }
  return notes;
}

/** The statuses whose owned_files are held right now: the task is being built or waits for its merge. */
const ACTIVE_OWNER_STATUSES = ['running', 'review', 'picked'];

/**
 * The changed paths that ANOTHER active task owns (its owned_files; a shared_patch is shared by design, so it is no
 * ownership here). A parked task (conflicts.js releasedNow) owns nothing until it is continued. Before this, such a change merged with only "WARNING ownership drift", and stopped only when git saw
 * a text conflict. Used by merge-track.mjs (a stop), receive and the pulse (early notes).
 *
 * B4 (review G3, config ownership.sharedPatchCollides, default on): the task's OWN shared_patch no longer covers a path
 * another active task owns. Before, a task could list another task's file in shared_patch and merge changes to it with
 * no stop. Such a path comes back with `via: 'shared_patch'`, so the message can say why. Turned off, the task's
 * shared_patch covers its paths as before. A path in the task's own owned_files is never foreign.
 * @param {string[]} paths the changed paths
 * @param {{ id: string, owned_files?: string[], shared_patch?: string[] } | null} task the task being checked (null:
 *   a wave track, nothing to compare)
 * @param {object[]} tasks every task in the queue
 * @param {{ sharedPatchCollides?: boolean }} [opts] overrides the config value
 * @returns {{ path: string, owner: string, via?: 'shared_patch' }[]}
 */
function foreignOwners(paths, task, tasks, opts = {}) {
  if (!task) return [];
  const collides = typeof opts.sharedPatchCollides === 'boolean' ? opts.sharedPatchCollides : sharedPatchCollidesConfig();
  const owned = (task.owned_files ?? []).map(norm).filter(Boolean);
  const patched = (task.shared_patch ?? []).map(norm).filter(Boolean);
  const mine = collides ? owned : [...owned, ...patched];
  // HF-6 (flow audit 12.12): a task in review holds only the owned paths its branch really changed, when the caller can
  // say which (opts.changedOf(o) -> paths, or null when not known: then the whole owned list holds, as before). A
  // finished track parked in review no longer stops every merge that touches a file it only listed. Running and picked
  // tasks keep their whole list: they may still change any of it.
  const changedOf = typeof opts.changedOf === 'function' ? opts.changedOf : null;
  // PARK-RELEASE-2 (finding PL-FINDING-122): a parked task has released its claims, the same rule as conflicts.js
  // activeFor (releasedNow), so it is no owner here either. Required lazily: this module stays pure for its tests.
  // CLAIM-SSOT-1: every caller (the write guard, receive, review items, the pulse) gets the same claim as fill
  // (conflicts.js effectiveClaims: released [], an idle review task its branch diff, [] when merged and its branch is
  // gone), with no changedOf needed. opts.changedOf stays an override for a review task (merge-track, cli/merge); when it
  // cannot say (null), effectiveClaims decides instead of the whole list.
  const { releasedNow, effectiveClaims } = require('./logic/conflicts.js');
  const now = Date.now();
  const others = (tasks ?? [])
    .filter((o) => o && o.id !== task.id && ACTIVE_OWNER_STATUSES.includes(o.status) && !releasedNow(o, now))
    .map((o) => {
      const owned = (o.owned_files ?? []).map(norm).filter(Boolean);
      const changed = o.status === 'review' && changedOf ? changedOf(o) : null;
      const held = Array.isArray(changed) ? changed : effectiveClaims(o, { now });
      // The whole list held: by reference (claimOf hands owned_files back as is) or, cicd-RV23, by value, so a copy also
      // takes the fast path. The slow path below would give the same answer, only slower.
      const list = o.owned_files ?? [];
      if (held === o.owned_files || (Array.isArray(held) && held.length === list.length && held.every((p, i) => p === list[i]))) return { id: o.id, owned };
      const ch = (held ?? []).map(norm).filter(Boolean);
      return { id: o.id, owned: ch.filter((p) => owned.some((e) => covers(e, p))) };
    })
    .filter((o) => o.owned.length);
  const out = [];
  const seen = new Set();
  for (const raw of paths ?? []) {
    const p = norm(raw);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    if (mine.some((e) => covers(e, p))) continue;
    const owner = others.find((o) => o.owned.some((e) => covers(e, p)));
    if (!owner) continue;
    // Named when only the task's own shared_patch would have covered the path (before B4 it merged with no stop).
    if (collides && patched.some((e) => covers(e, p))) out.push({ path: p, owner: owner.id, via: 'shared_patch' });
    else out.push({ path: p, owner: owner.id });
  }
  return out;
}

/**
 * HF-6: a changedOf for foreignOwners: the paths a task's branch `queue/<id>` changed since `base` (git diff
 * --name-only base...branch, renames as both names), cached per id; null when git cannot say (then the task's whole
 * owned list holds).
 */
function branchChangedOf({ cwd, base, branchPrefix = null }) {
  const cache = new Map();
  let prefix = branchPrefix;
  if (prefix == null) {
    try {
      prefix = require('./queueConfig.js').config()?.branchPrefix ?? 'queue/';
    } catch {
      prefix = 'queue/'; // error-ignored: the default prefix
    }
  }
  return (o) => {
    if (!o?.id || !base) return null;
    if (cache.has(o.id)) return cache.get(o.id);
    const branch = typeof o.branch === 'string' && o.branch ? o.branch : `${prefix}${o.id}`;
    let out = null;
    try {
      // quotepath off: a path with non-ASCII letters comes back as written, so it matches owned_files.
      const r = require('node:child_process').spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', `${base}...${branch}`], {
        encoding: 'utf8', windowsHide: true, timeout: 30_000,
      });
      if (r.status === 0) out = String(r.stdout).split(/\r?\n/).filter(Boolean);
    } catch {
      out = null; // error-ignored: not known, the whole owned list holds
    }
    cache.set(o.id, out);
    return out;
  };
}

/** The config value ownership.sharedPatchCollides (default on; an unreadable config keeps the default). */
function sharedPatchCollidesConfig() {
  try {
    return require('./queueConfig.js').config()?.ownership?.sharedPatchCollides !== false;
  } catch {
    return true;
  }
}

/**
 * The pulse lines for tracks whose branch changes files another active task owns, so it is seen before the merge.
 * @param {{ id: string }[]} tips the track tips (lib/conflictPredict.js tipsFor)
 * @param {object[]} tasks every task in the queue
 * @param {(tip: object) => string[]|null} filesOf the files the tip changed since the base (null: unknown)
 */
function ownershipPulseLines(tips, tasks, filesOf) {
  const byId = new Map((tasks ?? []).map((o) => [o.id, o]));
  const lines = [];
  for (const tip of tips ?? []) {
    const files = filesOf(tip);
    if (!files) continue;
    const foreign = foreignOwners(files, byId.get(tip.id) ?? null, tasks);
    if (!foreign.length) continue;
    const owners = [...new Set(foreign.map((f) => f.owner))].join(', ');
    const shown = foreign.slice(0, 5).map((f) => f.path).join(', ');
    lines.push(
      `OWNERSHIP: ${tip.id} changes ${foreign.length} file(s) owned by ${owners}: ${shown}${foreign.length > 5 ? ', …' : ''}. ` +
        'The merge stops on them; tell the track to leave them, or settle the ownership first.',
    );
  }
  return lines;
}

// ---- SEC-EASE-2: review stops at merge that only warn (owner 17.12) ------------------------------------------------
// The merge stops on an open HIGH finding only. A chosen reviewer with no (or no parsed) FINDINGS line, and open M or L
// review items, merge with one WARNING line; the items stay open on the task and are listed. The callers
// (cli/merge/mergeChecks.mjs, cli/merge.mjs, cli/merge/mergeSteps.mjs, cli/taskEdit.mjs) ask these two before they stop.
// review.missingStop true and reviewItems.stopAll true restore the old stops. Pure.

/**
 * The warning line when the review gate (lib/reviewItems.js reviewGate/mergeGate) fails only on missing reports, or null
 * when it passes or must stop: a HIGH, a stale review (commits after it), no readable receive time (fail closed), a
 * report bound to another sha or round (unbound), or review.missingStop true.
 * @param {{ missing?: string[], high?: object[], stale?: object|null, noSince?: boolean, unbound?: object[] } | null} gate
 * @param {object} [config]
 */
function reviewGateSoft(gate, config = {}) {
  if (config?.review?.missingStop === true || !gate) return null;
  const missing = Array.isArray(gate.missing) ? gate.missing : [];
  // Review M1: a report bound to another sha or round (unbound) is a review of other code, not a missing line: it stops.
  const unbound = Array.isArray(gate.unbound) ? gate.unbound : gate.unbound ? [gate.unbound] : [];
  if (!missing.length || (gate.high ?? []).length || gate.stale || gate.noSince || unbound.length) return null;
  return (
    `WARNING review: no FINDINGS report after the last receive from ${missing.join(', ')}; merged on a warning ` +
    '(an open high finding still stops; review.missingStop true in queue.config.json makes this a stop).'
  );
}

/**
 * The warning line when a task's open review items hold no HIGH (only M, L or unparsed ones), or null when none is
 * open, one is a HIGH (the stop stays), or reviewItems.stopAll is true (every open item stops, as before).
 * @param {{ id?: string, review_items?: object[] } | null} task
 * @param {object} [config]
 */
function reviewItemsSoft(task, config = {}) {
  const open = (Array.isArray(task?.review_items) ? task.review_items : []).filter((x) => x?.status === 'open');
  if (!open.length || config?.reviewItems?.stopAll === true) return null;
  if (open.some((x) => String(x?.severity ?? '').toUpperCase() === 'H')) return null;
  const keys = open.map((x) => String(x?.key ?? '?'));
  return (
    `WARNING review items: ${task?.id ?? '?'} has ${open.length} open review item(s) with no high finding ` +
    `(${keys.slice(0, 10).join(', ')}${keys.length > 10 ? ', ...' : ''}); not a stop, they stay open on the task ` +
    '(reviewItems.stopAll true in queue.config.json makes them a stop).'
  );
}

module.exports = {
  MERGE_STOP_EXTRA,
  AGENT_STEER,
  inStopFloor,
  reviewGateSoft,
  reviewItemsSoft,
  WARN_ONLY,
  NEW_TEST_FILES,
  autoOwnsNewTest,
  ACTIVE_OWNER_STATUSES,
  foreignOwners,
  branchChangedOf,
  ownershipPulseLines,
  inList,
  ownerNotes,
  isProtected,
  isMigrationPath,
  globMatch,
  readDiff,
  migrCovered,
  taskIdFromBranch,
  assessGuard,
  withPaths,
  CORE_PROTECTED,
  inFloor,
  resolveProtectedPaths,
};
