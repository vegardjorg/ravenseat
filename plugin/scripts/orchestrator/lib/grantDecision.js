// =============================================================
// grantDecision.js: one decision for every owned-files grant: grant, ask the owner, or refuse (GRANT-FILTER-1).
//
// Why: owner 13.12, "a better filter on file-change permissions; let almost everything that looks reasonable through".
// Before this, almost every owned-files question stopped on the owner: Q-<id>-FILES at add (cli/tasks.mjs), the
// --add-files refusals in a track (lib/ownedFilesAdd.js addFilesPlan) and receive's missing-protected lines. Tonight
// HOOK-FAILCLOSED-1, PERM-10, INSP-28/29 and BATCH-S19 all waited for a yes that was obviously fine, and a folder word in
// a mission ("Plugin", "docs", "migrations") became a question for a whole folder.
//
// grantDecision(task, path, ctx) -> { decision: 'grant' | 'ask' | 'refuse', reason, rule }:
//   refuse  (never granted, never asked; as before): not a repo-relative path, a hotspot, a file another active task owns.
//   ask     (the owner adds it): a folder entry, a link that leads outside the repo (repoRealPath), a protected auth or
//           RLS file the mission does not name, and the part of the HARD list (hardReason) where a wrong change does real harm (stillAsked):
//           secrets and env files, settings*.json, hooks.json, the queue config, CI, migrations, .claude/ and other tool
//           setup, the project catalog and every protected bare name or glob (manifests and lockfiles, CLAUDE.md ...)
//           but the test, lint and type configs (CHECK_CONFIG). An owner-approved task
//           (`approve --by owner` on record, never a JSON field) whose mission names exactly that file, outside a "do not
//           touch" sentence, is granted instead, with the reason logged.
//   review-grant (GRANT-AUTO-3, owner 22.12): agreed work gets every other source, test, doc, skill, agent and lint-rule
//           file without the owner: the rest of the hard list (guards and hooks, the gate and merge code, lib/settings,
//           red team tests), a registered guard script or test, and a protected file that is not plausible. GRANT-ASK-LESS-1
//           (owner 26.12) adds the push guard, lib/approval/, the grant rules, a .json data file in the code folder
//           (isCodeData) and the test, lint and type configs. An auth, RLS
//           or custom-folder migration file the mission names is one too. Logged, listed at receive, and receive starts
//           reviewer-security with the files named (reviewGrants, reviewGrantBrief). Never when the mission forbids the
//           file (by path, bare name or folder, forbidsChange) or cannot be read, or the guard registry cannot be read
//           (reviewGrant): those ask. A link to such a file, also one only on the task's branch, is a review-grant too
//           when its own name is granted; a link whose own name asks (.env, or a protected name that needs reviewGrant
//           and is a link on the task's branch) still asks.
//   grant   everything else that is plausible for agreed work (a proposal is asked): a free file, a new file in the
//           code folder, a file the title or mission names, a test file, a doc, a usage or help text, the CHANGELOG, a
//           file next to an owned file, or any non-guard file under plugin/ or scripts/. merge.autoAgreed off:
//           protected paths are asked.
//   text-edit (GRANT-TIER-1, owner 14.12 "som anbefalt": a deterministic rule, no model judge): only with the branch
//           diff (ctx.diff, receive) and BEFORE the hard ask. CLAUDE.md, CLAUDE.queue.md and *.md under docs/ or
//           plugin/docs/ (never README.md, never a file the hard list holds for another reason) are granted when the
//           mission names the file outside a "do not touch" sentence, its diff is at most TEXT_EDIT_MAX_LINES changed
//           lines, and no changed line has an `@` import or a word of TEXT_EDIT_WORDS. Otherwise ask, as before.
//   follow-on (GRANT-FOLLOW-1): with merge.autoAgreed on and agreed work, two kinds of NON-protected file are granted
//           by rule and logged (reason "follow-on-test: ..." or "own-changelog: ..."), where before they were a plain
//           free add with no reason: the test that matches an owned source file by name (followOnSource: the repo
//           layout tests/<dir>/__tests__/<name>.test.ts for plugin/scripts/<dir>/<name>.js, or a test next to the
//           source or in its __tests__/ folder) and the task's own changelog fragment changelog.d/<id>.md. Never a
//           protected path, a hard-list file, a red team test, a *.baseline.json or a guard test (tests/guards/ or
//           a guard-named test such as a hook-*.mjs script's). Another task's fragment is asked
//           (rule other-changelog), and a protected *.baseline.json is asked, never granted as plausible (rule baseline).
//           OWNED-FILES-AUTO-1 adds two: a *.test.* or *.spec.* file that imports an owned file (importedOwned), and a
//           file only tests use (reason "tests-only: ..."). Never a migration, an auth or RLS file or a guard test,
//           those in the guard registry included, and never a test or test helper of such a source or one that names auth
//           or RLS code (neverAutoFor), nor one that cannot be read where the task delivers it (repoReader,
//           OWNED-FILES-AUTO-2). A registered command that does not spell out its test files (an npm script, folder, glob
//           or name filter) may run any test, so then no test is granted (guardCommandFiles). A protected auth, RLS or
//           migration file the mission does not name is asked (rule never-auto), the other protected ones are a review-grant, and a free one is a
//           plain add as before, never an automatic grant.
//   baseline-guard (FRICTION-SMALL-1): a protected *.baseline.json is granted to agreed work that owns its guard (an
//           owned <stem>.* next to it) or follows it (an owned source whose test would sit there, followOnSource);
//           the merge is the check (lib/ratchetMerge.js checkBaselinesAtMerge: a raised count stops for the owner).
// Callers: lib/autoAgreed.js grantReason (the autoGrant of addFilesPlan, missingProtected and receiveLines, used by
// `edit --add-files` and receive, which passes the diff), lib/startChecks.js filesNeedingOwner and cli/tasks.mjs
// registerFilesQuestions (add: grants, and the asked files go on the task as named_protected, no question), and
// ruleGrants (receive applies the text-edit grants). Every automatic grant is logged (time log "files-auto-granted",
// the remark grantedRemark with by=auto-grant) and listed at receive (AUTO-GRANTED; a text-edit one also GRANTED BY RULE).
// The push guard and the write guard are not touched: this only decides ownership.
// Pure but for its reads: the mission file (repoMission), links on the way to the file (repoRealPath), another task's claim (lib/logic/conflicts.js effectiveClaims) may read its branch diff from
// git, as fill does (CLAIM-SSOT-1), and a test file's text and the guard registry are read from disk or, for a branch that
// is not checked out here, with `git cat-file` (repoReader; ctx.readText replaces it). Tested in
// tests/orchestrator/lib/__tests__/grantDecision.test.ts and grantTier.test.ts.
// =============================================================
'use strict';

const OFA = require('./ownedFilesAdd.js');
const G = require('./mergeGuard.js');
const AA = require('./autoAgreed.js');
const { parseJson } = require('./stateFile.js');

const GRANT = 'grant';
const ASK = 'ask';
const REFUSE = 'refuse';
/** Who an automatic grant is logged as. */
const GRANT_BY = 'auto-grant';
/** GRANT-AUTO-3: the rule name of a grant a reviewer checks instead of the owner; its reason starts with "review-grant:". */
const REVIEW_GRANT_RULE = 'review-grant';
/** The rule name of a grant from the branch diff (GRANT-TIER-1); its reason starts with "text-edit:". */
const TEXT_EDIT_RULE = 'text-edit';

/**
 * Secrets and env files: asked even when the path is not protected (a free .env is still a secret). Exact names only:
 * a source file about secrets (secretScan.js) is decided by GUARD_NAME inside a protected path, and is free outside.
 */
const SECRET_FILE =
  /(^|\/)(\.env(\.[^/]*)?|\.envrc|[^/]*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.netrc|\.pypirc|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|credentials?(\.[a-z0-9]+)?|secrets?(\.[a-z0-9]+)*)$/i;
/** Settings and permission files by name, protected or not (.claude/settings*.json, plugin/settings*.json, hooks.json). */
const SETTINGS_FILE = /(^|\/)(settings([.-][^/]*)?\.json|hooks\.json|permissionRules\.js)$/i;
/** CI workflows and repo automation. */
const CI_PATH = /(^|\/)(\.github|\.circleci|\.gitlab)\/|(^|\/)(\.gitlab-ci\.yml|azure-pipelines\.yml|\.travis\.yml|jenkinsfile)$/i;
/** Hook, agent, skill and editor setup folders (inside a protected path). */
const SETUP_FOLDER = /(^|\/)(hooks|agents|skills|\.claude|\.claude-plugin|\.husky|\.githooks|\.agents|\.cursor|\.codex|\.vscode|eslint-rules)\//i;
/** A settings file or folder of a client (clients/table.js `settingsPaths`), the agents the user added included: setup too. */
const clientSetup = (s) => G.inList(s, Object.values(require('./clients/table.js').CLIENTS).flatMap((c) => c.settingsPaths ?? []));
/** A guard, hook, permission, settings, secret or sandbox file by its name (inside a protected path). */
const GUARD_NAME = /(guard|hook|permission|settings|secret|sandbox|approvalask)/i;
/** The modules that carry the grant, guard, merge and config rules themselves (AUTO-MERGE-1 review M1, OF-1 H2). */
const RULE_MODULE =
  /(^|\/)(lib\/(settings\/|approval\/|ownedFilesAdd\.js$|autoAgreed\.js$|grantDecision\.js$|queueConfig\.js$|mergeGuard\.js$|hotspots\.js$|pushGuard[^/]*$|trackGuard\.js$|approvalAsk\.js$|permissionRules\.js$|shellCommands\.js$|ownerMark\.js$)|merge-track\.mjs$)/i;
/** Red team tests check the guards themselves. */
const RED_TEAM = /(^|\/)redteam\//i;
/** A ratchet baseline (lib/ratchetMerge.js RATCHET_FILE): a tightened and a loosened one look alike, so it is guard work. */
const BASELINE = /(^|\/)[^/]+\.baseline\.json$/i;
/** GRANT-FOLLOW-1: the rule name and the reason codes of a follow-on grant. */
const FOLLOW_ON_RULE = 'follow-on';
/** plausibleReason's reason for a file the mission names. */
const NAMED = 'named in the mission';
const FOLLOW_ON_TEST = 'follow-on-test';
const OWN_CHANGELOG = 'own-changelog';
/** FRICTION-SMALL-1: the rule (and reason code) of a ratchet baseline granted to the task that owns its guard. */
const BASELINE_GUARD = 'baseline-guard';
/** The reasons ownedFilesAdd.addFilesPlan logs for a free path: a follow-on grant's, and a link's to a review-grant file. */
const FOLLOW_ON_REASON = /^(follow-on-test|own-changelog|tests-only|review-grant):/;
/** OWNED-FILES-AUTO-1: the reason code of a helper, fixture or snapshot that only tests use. */
const TESTS_ONLY = 'tests-only';
/** A folder that holds only test files. */
const TEST_FOLDER = /(^|\/)(__tests__|__snapshots__|__fixtures__|__mocks__|tests?)\//i;
/** Documentation by its extension alone: a code file in a docs/ folder is code. */
const DOC_EXT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
/** The words with "auth" in them that are about a writer; every other one (useauth, authorized, authguard) is auth. */
const AUTHOR_WORD = /^(co)?author(s|ed|ing|ship)?$/;
/** A guard command that runs test files; what follows must be exact paths of test files (guardCommandFiles). */
const TEST_RUN = /^(?:(?:(?:npx|pnpm|yarn|bunx) )?(?:vitest(?: run)?|jest|playwright test)|node --test) (.+)$/;
/** A plain relative path: no glob, option, "..", quote, shell or regex character. */
const PLAIN_PATH = /^(?:[\w@][\w@.-]*\/)*[\w@][\w@.-]*$/;
/** One static checker and its plain arguments, with nothing chained to it: it runs no test. */
const STATIC_CHECK = /^(?:npx )?(?:eslint|tsc|prettier|stylelint)(?: [\w@.,:=/*-]+)*$/;
/** A test file name: <stem>.test.<ext> or <stem>.spec.<ext>. */
const TEST_NAME = /^(.+)\.(test|spec)\.[cm]?[jt]sx?$/i;
/** The repo's guard tests (fix round 1, M1): never a follow-on grant. */
const GUARD_TESTS = /(^|\/)tests\/guards\//i;
/** A source file extension a follow-on test may match. */
const SOURCE_EXT = /\.[cm]?[jt]sx?$/i;
/** The project catalog: the design choices a track works under. */
const CATALOG = /(^|\/)(docs\/queue\/catalog|\.ravenseat\/queue\/catalog)\//i;
/** The queue's own config files (also on the floor, lib/mergeGuard.js CORE_PROTECTED). */
const QUEUE_CONFIG = /(^|\/)(queue\.config\.json|settings\.queue\.json|claude\.queue\.md)$/i;

/**
 * The code that runs or reads the gates and the reviews (GRANT-FILTER-1 review L1/L2): a track that could change it
 * could weaken the checks its own delivery passes. The quick gate, the gate runner and precheck, the test-weakening
 * and review-signal checks, the gate evidence, the review items and the merge checks, receive, the test runners and
 * the shipped CI template.
 */
const GATE_MODULE =
  /(^|\/)(lib\/(quickGate|gateRun|gatePrecheck|gateEvidence|knownBugGate|testWeakening|reviewSignals|reviewItems)\.js$|(gates|receive|test-changed|test-phases|precheck-guards)\.mjs$|merge\/mergeChecks\.mjs$|templates\/ci-[^/]*$)/i;

/**
 * GRANT-AUTO-3 (owner 22.12): what still asks on the hard list (stillAsked). Settings by name; the setup folders of
 * Claude Code, other tools and git hooks; and the shipped CI templates.
 */
const SETTINGS_JSON = /(^|\/)(settings([.-][^/]*)?\.json|hooks\.json)$/i;
const ASKED_SETUP = /(^|\/)\.(claude|claude-plugin|husky|githooks|agents|cursor|codex|vscode)\//i;
const CI_TEMPLATE = /(^|\/)templates\/ci-[^/]*$/i;
/**
 * GRANT-ASK-LESS-1 (owner 26.12): the protected names (lib/queueConfig.js protectedPaths) that hold only test, lint or
 * type config, so a reviewer checks them. Left out, since they hold more (packages, scripts or git hooks): pyproject.toml,
 * Cargo.toml, setup.cfg, tox.ini, Makefile, Justfile and .pre-commit-config.yaml. A new name asks until it is added here.
 */
const CHECK_CONFIG =
  /(^|\/)((vitest|jest|playwright|cypress|eslint)\.config\.[^/]+|vitest\.workspace\.[^/]+|karma\.conf\.[^/]+|\.(mocharc|eslintrc)[^/]*|tsconfig[^/]*\.json|biome\.json[^/]*|phpunit\.xml[^/]*|\.golangci\.[^/]+|(pytest|mypy)\.ini|conftest\.py|\.(coveragerc|flake8|rspec))$/i;
/** GRANT-AUTO-3: a source, script, doc, skill, agent or lint-rule file by its extension (SQL is left out: it may be RLS). */
const REVIEWED_EXT =
  /\.([cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kts?|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|ps1|psm1|cmd|bat|css|scss|less|html|mdx?|markdown|txt|rst|adoc)$/i;
/** A path with a hidden folder in it: tool setup, never source. */
const HIDDEN_FOLDER = /(^|\/)\.[^/]+\//;

/**
 * GRANT-TIER-1: the instruction and doc files the `text-edit` rule may grant (owner 14.12, "som anbefalt"): CLAUDE.md
 * and CLAUDE.queue.md (any folder), and the Markdown files under docs/ or plugin/docs/. A narrowed form of
 * plausibleReason's doc test (isDocFile), never README.md (the owner holds it).
 */
const TEXT_EDIT_NAME = /(^|\/)(claude\.md|claude\.queue\.md)$/i;
const TEXT_EDIT_DOCS = /^(plugin\/)?docs\/.+\.md$/i;
const README = /(^|\/)readme(\.[^/]*)?$/i;
/** At most this many changed lines (added plus removed) in the file's diff for a `text-edit` grant. */
const TEXT_EDIT_MAX_LINES = 10;
/**
 * A changed line with one of these asks the owner: an `@` import (Claude Code loads the file it names), or a word of a
 * hook, permission, allow/deny, settings or command rule, or an instruction word (English and Norwegian: owner, merge,
 * run, always, must, alltid, må ...). Fixed on purpose (no setting): a rule, not a judge, cannot be talked into a grant.
 * Matched without case, after NFKC, as a part of a word ("allowed" has "allow"); a false hit only asks.
 */
const TEXT_EDIT_AT_IMPORT = /(^|[\s([`'"])@[~\w./\\-]/;
const TEXT_EDIT_WORDS = Object.freeze([
  'hook', 'permission', 'allow', 'deny', 'settings', 'sandbox', 'bypass', 'dangerous', 'guard', 'approv', 'override',
  'ignore', 'disable', 'skip', 'force', 'push', 'no-verify', 'mcp', 'secret', 'token', 'bash', 'powershell', 'always',
  'never', 'must', 'owner', 'merge', 'commit', 'run', 'trust', 'alltid', 'aldri', 'må', 'skal', 'ikke', 'eier',
  'godkjenn',
  // GRANT-TIER-1 review r2 L1: "tracks may edit .claude/ files without asking" passed the list.
  'ask', '.claude', 'may', 'without', 'instead',
]);
/**
 * A changed line the word list cannot read safely asks too (GRANT-TIER-1 review M1): a hidden or control character
 * (lib/helperScan.js, the INVISIBLE set of hiddenCharWarning, plus every format, private-use or control character but
 * tab) can split a rule word ("al<U+200B>low"), and a letter or mark outside ASCII after NFKC can stand in for one
 * (a Cyrillic er, U+0440, for the "p" of "permission"). The labels textEditWord returns for them.
 */
const TEXT_EDIT_HIDDEN = 'a hidden or control character';
const TEXT_EDIT_NON_ASCII = 'a letter outside ASCII';
const HIDDEN_CHAR = /[\p{Cf}\p{Co}]|(?!\t)\p{Cc}/u;
const NON_ASCII_LETTER = /(?![\x00-\x7F])[\p{L}\p{M}]/u;

/** Is the path an instruction or doc file the `text-edit` rule covers (never README.md)? */
function isTextEditFile(p) {
  const s = OFA.norm(p);
  if (!s || s.endsWith('/') || README.test(s)) return false;
  return isDocFile(s) && (TEXT_EDIT_NAME.test(s) || TEXT_EDIT_DOCS.test(s));
}

/**
 * One file's part of a unified diff (`git diff`), or null when the diff does not change it: the added lines, the number
 * of removed lines, and whether the file is new, deleted, renamed or copied, binary, or has a mode change (each asks).
 * The path is matched with its exact case first; without case only when exactly one part matches that way (review L2:
 * a branch with both docs/Guide.md and docs/guide.md must never read one file's lines for the other).
 * @param {string} diff the whole diff
 * @param {string} p the path ("/" separators)
 * @returns {{ added: string[], removed: string[], changed: number, special: string|null } | null}
 */
function fileDiff(diff, p) {
  const want = OFA.norm(p);
  if (typeof diff !== 'string' || !want) return null;
  const parts = diffParts(diff);
  const exact = parts.find((x) => x.names.has(want));
  if (exact) return exact.file;
  const loose = parts.filter((x) => [...x.names].some((n) => n.toLowerCase() === want.toLowerCase()));
  return loose.length === 1 ? loose[0].file : null;
}

/** Every file part of a unified diff: its names (exact case, "/" separators) and fileDiff's reading of it. */
function diffParts(diff) {
  const strip = (x) => {
    const t = String(x ?? '').trim().replace(/^"|"$/g, '');
    if (t === '/dev/null') return null;
    return OFA.norm(t.replace(/^[ab]\//, ''));
  };
  const out = [];
  for (const part of diff.split(/^diff --git /m).slice(1)) {
    const lines = part.split(/\r?\n/);
    const head = lines[0] ?? '';
    const names = new Set();
    let special = null;
    let body = -1;
    for (let i = 1; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('@@')) {
        body = i;
        break;
      }
      if (l.startsWith('--- ') || l.startsWith('+++ ')) {
        const n = strip(l.slice(4));
        if (n) names.add(n);
      } else if (/^new file mode/.test(l)) special = 'a new file';
      else if (/^deleted file mode/.test(l)) special = 'a deleted file';
      else if (/^(rename|copy) (from|to) /.test(l)) {
        special = 'a renamed or copied file';
        names.add(strip(l.replace(/^(rename|copy) (from|to) /, '')));
      } else if (/^(old|new) mode /.test(l)) special = special ?? 'a mode change';
      else if (/^Binary files /.test(l) || /^GIT binary patch/.test(l)) special = 'a binary file';
    }
    // No ---/+++ lines (a mode change, a pure rename, a binary file): the names come from the header "a/x b/y".
    if (!names.size) {
      const m = head.match(/^a\/(.+) b\/(.+)$/);
      if (m) for (const n of [m[1], m[2]]) names.add(strip(n));
    }
    const added = [];
    const removed = [];
    if (body >= 0)
      for (const l of lines.slice(body)) {
        if (l.startsWith('@@') || l.startsWith('\\')) continue;
        if (l.startsWith('+')) added.push(l.slice(1));
        else if (l.startsWith('-')) removed.push(l.slice(1));
      }
    names.delete(null);
    out.push({ names, file: { added, removed, changed: added.length + removed.length, special } });
  }
  return out;
}

/**
 * The rule word or `@` import in a changed line, or the reason the line cannot be read safely (TEXT_EDIT_HIDDEN,
 * TEXT_EDIT_NON_ASCII), or null. The hidden characters are read on the raw line; the words and letters after NFKC
 * (the full-width letters U+FF41 U+FF4C U+FF4C U+FF4F U+FF57 read as "allow").
 */
function textEditWord(line) {
  const raw = String(line ?? '');
  if (HIDDEN_CHAR.test(raw) || require('./helperScan.js').hiddenCharWarning('line', raw, 'line')) return TEXT_EDIT_HIDDEN;
  const s = raw.normalize('NFKC');
  if (HIDDEN_CHAR.test(s)) return TEXT_EDIT_HIDDEN;
  if (TEXT_EDIT_AT_IMPORT.test(s)) return '@ import';
  const low = s.toLowerCase();
  const w = TEXT_EDIT_WORDS.find((x) => low.includes(x));
  if (w) return w;
  return NON_ASCII_LETTER.test(s) ? TEXT_EDIT_NON_ASCII : null;
}

/**
 * Does the task's title, mission or bonus name exactly this path, outside a "do not touch" sentence? A root file is
 * named by its bare name ("CLAUDE.md" is the root CLAUDE.md, never a nested one); a nested file needs its folder, as
 * lib/autoAgreed.js missionNames reads it.
 */
function namesExactly(task, s) {
  const low = OFA.norm(s).toLowerCase();
  let named = false;
  for (const n of AA.namedFiles(task)) if (low === n || (n.includes('/') && low.endsWith(`/${n}`))) named = true;
  return named && !forbidsChange(task, s, { strict: true });
}

/**
 * The task with its mission TEXT (review L1): a mission moved to a file holds the file's path in task.mission, and the
 * path names no file the mission text names. `readMission` (the caller's lib/missionPath.js readMissionText; this module
 * reads no file) gives the text, or null for a refused or missing file: then the task is read as it is (the path names
 * nothing, so the rule asks).
 * @param {object} task
 * @param {((mission: string) => string|null)|undefined} readMission
 */
function withMissionText(task, readMission) {
  if (typeof readMission !== 'function' || typeof task?.mission !== 'string' || !task.mission.trim()) return task;
  let text = null;
  try {
    text = readMission(task.mission);
  } catch {
    text = null; // error-ignored: an unreadable mission file names nothing; the rule asks
  }
  return typeof text === 'string' && text !== task.mission ? { ...task, mission: text } : task;
}

/**
 * The `text-edit` rule (GRANT-TIER-1): a small text edit to an instruction or doc file the task names is granted from
 * the branch diff, by a fixed rule (no model). Null when the rule does not apply (no diff, another file, the file not in
 * the diff); otherwise { grant, reason, lines }. Never for README.md or a file the hard list holds for another reason
 * than being a protected instruction file (hardCode 'protected-name', or 'queue-config' for CLAUDE.queue.md only).
 * @param {object} task
 * @param {string} s a normalised path
 * @param {{ diff?: string, protectedPaths?: string[], config?: object, readMission?: (mission: string) => string|null }} ctx
 *   readMission: the mission text of a mission moved to a file (withMissionText); without it task.mission is read as is.
 */
function textEditCheck(task, s, { diff, protectedPaths, config, readMission } = {}) {
  if (typeof diff !== 'string' || !isTextEditFile(s)) return null;
  const fd = fileDiff(diff, s);
  if (!fd) return null;
  const no = (why) => ({ grant: false, reason: `text-edit: ${why}`, lines: fd.changed });
  const hard = hardCode(s, protectedPaths);
  const name = s.toLowerCase().split('/').pop();
  if (hard && hard.code !== 'protected-name' && !(hard.code === 'queue-config' && name === 'claude.queue.md'))
    return no(`${hard.reason}, not only an instruction file`);
  if (!AA.on(config)) return no('merge.autoAgreed off');
  if (!AA.agreed(task)) return no('a proposal, not agreed work yet');
  if (!namesExactly(withMissionText(task, readMission), s)) return no('the mission does not name the file (or only in a sentence that forbids a change)');
  if (fd.special) return no(`${fd.special}, not a text edit`);
  if (fd.changed > TEXT_EDIT_MAX_LINES) return no(`${fd.changed} changed lines, over ${TEXT_EDIT_MAX_LINES}`);
  // Removed lines too: taking a rule out of an instruction file changes it as much as adding one.
  for (const l of [...fd.added, ...fd.removed]) {
    const w = textEditWord(l);
    if (w) return no(w === TEXT_EDIT_HIDDEN || w === TEXT_EDIT_NON_ASCII ? `a changed line has ${w}` : `a changed line has "${w}"`);
  }
  return { grant: true, reason: `text-edit: a small text edit (${fd.changed} line${fd.changed === 1 ? '' : 's'}) to an instruction or doc file the mission names`, lines: fd.changed };
}

/** Is it a secrets, env or package-manager credentials file, by its name? */
const isSecretFile = (p) => SECRET_FILE.test(OFA.norm(p).toLowerCase());

/** The protected bare name or glob (not a folder entry) that matches the path, or null. */
function protectedName(s, protectedPaths) {
  for (const e of [...G.CORE_PROTECTED, ...OFA.protectedList(protectedPaths)]) {
    const n = OFA.norm(e);
    if (!n || n.endsWith('/')) continue;
    if (G.inList(s, [n])) return n;
  }
  return null;
}

/**
 * Why the path is on the HARD list (the owner adds it), or null. Secrets and env files always; the rest only inside a
 * protected path (src/hooks/useAuth.ts is an ordinary file).
 * @param {string} p a normalised path (not a folder)
 * @param {string[]|undefined} protectedPaths
 */
function hardReason(p, protectedPaths) {
  return hardCode(p, protectedPaths)?.reason ?? null;
}

/**
 * hardReason with the kind of entry it is (GRANT-TIER-1: the `text-edit` rule may pass only a protected instruction
 * file, never a file the list holds for another reason). Every entry of the hard list is kept, in the same order.
 * @returns {{ code: string, reason: string } | null}
 */
function hardCode(p, protectedPaths) {
  const s = OFA.norm(p);
  const low = s.toLowerCase();
  const name = low.split('/').pop();
  const hit = (code, reason) => ({ code, reason });
  if (SECRET_FILE.test(low)) return hit('secret', 'a secrets, env or package-manager credentials file');
  if (G.isMigrationPath(s)) return hit('migration', 'a migration');
  if (SETTINGS_FILE.test(low)) return hit('settings', 'a settings or permission file');
  if (!OFA.isProtected(s, protectedPaths)) return null;
  if (QUEUE_CONFIG.test(low)) return hit('queue-config', 'the queue config');
  if (CI_PATH.test(low)) return hit('ci', 'a CI workflow or repo automation');
  if (RED_TEAM.test(low)) return hit('red-team', 'a red team test (it checks the guards)');
  if (RULE_MODULE.test(low)) return hit('rule-module', 'a module that carries the grant, guard, merge or config rules');
  if (GATE_MODULE.test(low)) return hit('gate-module', 'code that runs or reads the gates and reviews');
  if (GUARD_NAME.test(name)) return hit('guard-name', 'the guard, hook, permission or settings core');
  if (SETUP_FOLDER.test(low) || clientSetup(s)) return hit('setup', 'hook, agent, skill or editor setup');
  if (CATALOG.test(low)) return hit('catalog', 'the project catalog (the rules a track works under)');
  const bare = protectedName(s, protectedPaths);
  if (bare) return hit('protected-name', `a protected config, manifest or instruction file (${bare})`);
  return null;
}

/**
 * GRANT-AUTO-3: does this hard-list path still ask the owner? True for a secret, a migration, settings and hooks.json,
 * the queue config, CI, the setup folders, the catalog and every protected bare name but a CHECK_CONFIG. Every other
 * hard-list file is a review-grant for agreed work (reviewGrant). A path on both lists asks, so this is read first. An
 * auth or RLS file is decided later, with the never-automatic files.
 * @param {string} s a normalised path that hardCode holds
 */
function stillAsked(s, protectedPaths) {
  if (SECRET_FILE.test(s) || G.isMigrationPath(s) || SETTINGS_JSON.test(s)) return true;
  if (!OFA.isProtected(s, protectedPaths)) return false;
  return (
    clientSetup(s) || [QUEUE_CONFIG, CI_PATH, CI_TEMPLATE, ASKED_SETUP, CATALOG].some((re) => re.test(s)) || (!CHECK_CONFIG.test(s) && protectedName(s, protectedPaths) != null)
  );
}

/** GRANT-ASK-LESS-1: a data file (.json) in the protected code folder, such as lib/settings/keywords.json. */
const isCodeData = (s) => /\.json$/i.test(s) && OFA.CODE_FOLDERS.some((f) => s.toLowerCase().startsWith(f));

/**
 * GRANT-AUTO-3 (owner 22.12, "agreed work gets every source file it needs"): may a reviewer check this file instead of
 * the owner? Agreed work with merge.autoAgreed on, a mission that can be read and does not forbid the file, a source,
 * test, doc, skill, agent or lint-rule file, a CHECK_CONFIG or isCodeData file (never one in a hidden folder), no auth,
 * RLS or migration file, a guard registry that can be read, and no link on the task's branch. Each doubt is a no, so the
 * owner is asked.
 * @param {{ anyKind?: boolean }} o anyKind: the rules before granted the file whatever its extension (plausibleReason)
 */
function reviewGrant(task, s, { config, protectedPaths, readText, realPath, anyKind = false }) {
  if (!AA.on(config) || !AA.agreed(task) || missionUnread(task)) return false;
  if (BASELINE.test(s) || HIDDEN_FOLDER.test(s) || stillAsked(s, protectedPaths)) return false;
  const test = AA.isTrackTest(s) || RED_TEAM.test(s) || TEST_FOLDER.test(s);
  if (!anyKind && !test && !REVIEWED_EXT.test(s) && !CHECK_CONFIG.test(s) && !isCodeData(s)) return false;
  if (isAuthPath(s) || G.isMigrationPath(s, config?.migrations) || forbidsChange(task, s)) return false;
  try {
    readGuards(config, readText);
  } catch {
    return false; // error-ignored: fails closed, a registry that cannot be read asks the owner
  }
  return realPath(s, { branch: true }) != null;
}

/** Has the task no mission text: an empty mission, or a mission file (withMissionText) that could not be read? */
function missionUnread(task) {
  const m = String(task?.mission ?? '').trim();
  return !m || /^\S+\.(md|txt|json)$/i.test(m);
}

/** GRANT-AUTO-3: the default mission reader (withMissionText) for a caller that gives none, such as edit --add-files. */
function repoMission(mission) {
  const own = process.env.QUEUE_GIT;
  const r = own ? { main: own, tree: own } : require('./projectRoot.js').roots();
  return require('./missionPath.js').readMissionText(mission, { roots: [r.tree, r.main], dataFolder: require('./queueConfig.js').dataFolder() });
}

/**
 * GRANT-AUTO-3: the default real-path reader of a decision, (p, { branch }) => the repo-relative path the file really
 * is (the path itself when no link is on the way, or when nothing is there yet), or null when it leads outside the repo
 * or cannot be resolved. `branch` also looks for a link (or a submodule) on the task's own branch when that branch is
 * not checked out here: any link there is null. `follow` with it reads where that link points instead, and gives the path
 * it leads to in the repo (null when that cannot be read or is not in the repo).
 * @param {object|null} task
 * @param {{ roots?: { main: string, tree: string }, lsTree?: (root: string, branch: string, paths: string[]) => string,
 *   linkText?: (root: string, branch: string, p: string) => string|null }} o
 */
function repoRealPath(task, { roots, lsTree = branchModes, linkText = branchText } = {}) {
  const branch = typeof task?.branch === 'string' ? task.branch.trim() : '';
  /** The first link (or submodule) on the way to `p` on the branch, as { mode, path }, or null. */
  const linkOn = (root, p) => {
    const parts = p.split('/');
    const steps = parts.map((_x, i) => parts.slice(0, i + 1).join('/'));
    // git lists a folder's other entries too when a path below it is asked for, so only the steps themselves count.
    const links = lsTree(root, branch, steps).split('\0').map((e) => ({ mode: e.slice(0, 6), path: e.slice(e.indexOf('\t') + 1) }));
    return links.find((e) => /^1[26]0000$/.test(e.mode) && steps.includes(e.path)) ?? null;
  };
  /** Where `p` leads on the branch, each link on the way read (at most 8), or null. */
  const followed = (root, p) => {
    const { posix } = require('node:path');
    let at = p;
    for (let i = 0; i < 8; i++) {
      const link = linkOn(root, at);
      if (!link) return at;
      const text = link.mode === '120000' ? linkText(root, branch, link.path) : null;
      const to = text ? inRepo(root, text) : null;
      if (to == null) return null;
      at = posix.join(to.abs ? '.' : posix.dirname(link.path), to.path, at.slice(link.path.length));
      if (at === '..' || at.startsWith('../')) return null;
    }
    return null;
  };
  return (p, { branch: onBranch = false, follow = false } = {}) => {
    try {
      const own = process.env.QUEUE_GIT;
      const r = roots ?? (own ? { main: own, tree: own } : require('./projectRoot.js').roots());
      const here = branch && checkedOutBranch(r.tree) === branch;
      const real = diskReal(here ? r.tree : r.main, p);
      if (real == null || !onBranch || !branch || here) return real;
      if (follow) return followed(r.main, p);
      return linkOn(r.main, p) ? null : real;
    } catch {
      return null; // error-ignored: fails closed, a path that cannot be resolved asks the owner
    }
  };
}

/**
 * A link's text as { path, abs }: with "/" separators, and an absolute one inside the repo (any case, as Windows and macOS
 * read it) as its path from the root. null for an absolute one outside it.
 */
function inRepo(root, text) {
  const { posix } = require('node:path');
  const t = text.replace(/\\/g, '/');
  if (!/^(?:\/|[a-z]:)/i.test(t)) return { path: t, abs: false };
  const at = posix.normalize(t);
  const top = `${posix.normalize(String(root).replace(/\\/g, '/')).replace(/\/+$/, '')}/`;
  return at.toLowerCase().startsWith(top.toLowerCase()) ? { path: at.slice(top.length), abs: true } : null;
}

/** The repo-relative real path of `p` under `root` (its nearest existing parent resolved), or null when it leads outside. */
function diskReal(root, p) {
  const fs = require('node:fs');
  const path = require('node:path');
  const there = (x) => fs.lstatSync(x, { throwIfNoEntry: false }) != null;
  if (!there(root)) return p;
  const rest = [];
  let at = path.join(root, p);
  while (!there(at)) {
    rest.unshift(path.basename(at));
    at = path.dirname(at);
  }
  // A link that points nowhere is there and does not resolve: this throws, and the caller asks.
  const rel = path.relative(fs.realpathSync.native(root), path.join(fs.realpathSync.native(at), ...rest));
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : OFA.norm(rel);
}

/** `git ls-tree` of the paths on `branch` ("<mode> <type> <hash>\t<path>\0" each), "" when the branch is not there. */
function branchModes(root, branch, paths) {
  const r = require('node:child_process').spawnSync('git', ['--no-optional-locks', '--literal-pathspecs', 'ls-tree', '-z', `refs/heads/${branch}`, '--', ...paths], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
  });
  if (!r.error && r.status === 128 && /not a valid object name/i.test(r.stderr)) return '';
  if (r.error || r.status !== 0) throw r.error ?? new Error(`git ls-tree: exit ${r.status}`);
  return r.stdout;
}

/**
 * Did the owner approve the task (and it is past the proposal)? Only the record `ravenseat approve --by owner` writes
 * counts (cli/owner.mjs cmdApprove: approved_by and the `approved` time together; the push guard denies a queue agent
 * both `approve` and `--by owner`). Never the free-text `added_by` (review M1, round 2): a task added with
 * {"added_by":"owner"} in its JSON is not an owner approval, and `add` drops an approved_by in the JSON
 * (cli/tasks.mjs cmdAdd).
 */
function ownerApproved(task) {
  if (!AA.agreed(task)) return false;
  return /^owner$/i.test(String(task.approved_by ?? '').trim()) && typeof task.approved === 'string' && !!task.approved.trim();
}

/**
 * Does the task text name the path only in a sentence that forbids a change ("do not touch X";
 * lib/startChecks.js forbiddenPaths)? Read over the shortest form the mission names it in (a path named as
 * "lib/x.js" is found in every sentence that names it in a longer form too), with the bonus lines (review M1, round 2).
 * GRANT-AUTO-3: a ban on the bare file name or on a folder above the file counts too (bansNameOrFolder), unless the
 * mission also names this very path in a sentence that forbids nothing.
 * PLUGIN-INBOX-1: read without the answers from a chat, so none of them lifts a ban, and with them, so a ban in one counts.
 * ASK-LESS-1: "do not name X" is no ban on X. `strict` is for the rules that grant BECAUSE the mission names the file: there
 * such a sentence is still no reason, so "do not print .env" in an owner-approved mission never grants .env.
 */
function forbidsChange(task, s, { strict = false } = {}) {
  const low = s.toLowerCase();
  return [{}, { chat: true }].some((o) => {
    let key = low;
    const names = AA.namedFiles(task, o);
    for (const n of names) if (n.includes('/') && low.endsWith(`/${n}`) && n.length < key.length) key = n;
    const text = { ...task, mission: AA.missionText({ mission: task?.mission, bonus: task?.bonus }, o) };
    if (require('./startChecks.js').forbiddenPaths(text, [key], { strict }).length) return true;
    return !names.has(key) && bansNameOrFolder(task, low, { ...o, strict });
  });
}

/**
 * What a ban leaves out ("never edit files outside lib/", "never writes outside the plugin folder"): the path after these
 * words is not the forbidden one.
 */
const BAN_LEAVES_OUT =
  /\boutside(?: of)?\s+the\s+[`'"]?[\w./*-]+[`'"]?\s+(?:folder|directory)\b|\b(?:outside(?: of)?|except(?: for| in)?|other than)\s+[`'"]?[\w./*-]+/gi;
/** "the hooks folder": a folder named by one word. One word alone ("tests") is prose, so without this or a "/" it is no path. */
const FOLDER_WORD = /[`'"]?([\w.-]+)[`'"]?\s+(?:folder|directory)\b/gi;

/**
 * GRANT-AUTO-3: does a sentence that forbids a change name the file by its bare name, a folder above it (whole, or its
 * end: "lib/approval/" for plugin/lib/approval/) or a glob? What counts as a ban is startChecks.js banSentences' rule, as
 * for a path. One such sentence is enough, also when another one names the same bare name or folder without a ban: which
 * file is meant is then not clear, so the owner is asked.
 * @param {string} low the normalised path, lower case
 * @param {{ chat?: boolean, strict?: boolean }} o chat: as in autoAgreed.js missionText; strict: as in forbidsChange
 */
function bansNameOrFolder(task, low, { strict = false, ...o }) {
  const parts = low.split('/');
  const folders = parts.slice(0, -1).map((_x, i) => parts.slice(0, i + 1).join('/'));
  const endsIn = (full, t) => full === t || full.endsWith(`/${t}`);
  const names = (word) => {
    const t = word
      .replace(/^[`'"]+|[`'".:!?]+$/g, '')
      .replace(/^\*\*(.+)\*\*$/, '$1')
      .replace(/^\.?\//, '')
      .replace(/(?:\/\*{1,2})+$/, '/')
      .replace(/\*{3,}/g, '**')
      .toLowerCase();
    // A glob with many wildcards is not matched (its regular expression could be slow): it counts, so the owner is asked.
    if (/[*?]/.test(t)) return /\w/.test(t) && (t.split(/[*?]+/).length > 6 || parts.some((_x, i) => G.globMatch(t, parts.slice(i).join('/'))));
    if (t.endsWith('/')) return folders.some((f) => endsIn(f, t.slice(0, -1)));
    return t.includes('/') ? folders.some((f) => endsIn(f, t)) : t === parts[parts.length - 1];
  };
  // An empty line after the title, as in forbiddenPaths: it is no start of the mission's first sentence.
  const text = `${task?.title ?? ''}\n\n${AA.missionText({ mission: task?.mission, bonus: task?.bonus }, o)}`.replace(/\\/g, '/');
  return require('./startChecks.js')
    .banSentences(text, { strict })
    .some(({ line, ban }) => ban && line.replace(BAN_LEAVES_OUT, ' ').replace(FOLDER_WORD, '$1/').split(/[\s,;()[\]{}<>]+/).some(names));
}

/** A doc by its folder (docs/, doc/) or its extension: plausibleReason's doc test. */
function isDocFile(s) {
  const low = OFA.norm(s).toLowerCase();
  return /(^|\/)docs?\//.test(low) || /\.(md|mdx|markdown|txt|rst|adoc)$/.test(low.split('/').pop());
}

/**
 * Why a protected, non-hard path is plausible for the task, or null.
 * @param {object} task
 * @param {string} s a normalised path
 */
function plausibleReason(task, s, { diff } = {}) {
  const low = s.toLowerCase();
  const name = low.split('/').pop();
  // GRANT-TIER-1 (narrowed, not duplicated): with the branch diff at hand, an instruction or doc file is the `text-edit`
  // rule's alone (grantDecision runs it first). Its "no" is the answer, so the doc, plugin/ and next-to rules below never
  // grant a long or rule-changing edit to a protected docs/ or plugin/docs/ file. Without a diff (add, edit), as before.
  if (typeof diff === 'string' && isTextEditFile(s) && fileDiff(diff, s)) return null;
  // A name only in a "do not touch X" sentence is no reason (the other reasons below still are).
  if (AA.missionNames(task, s) && !forbidsChange(task, s, { strict: true })) return NAMED;
  if (AA.isTrackTest(s)) return 'a test file of the track';
  if (/^changelog(\.[a-z]+)?$/.test(name)) return 'the CHANGELOG';
  if (isDocFile(s)) return 'a doc';
  if (/(usage|help)/.test(name)) return 'a usage or help text';
  const near = (task?.owned_files ?? []).map((e) => OFA.norm(e)).find((e) => e && !e.endsWith('/') && OFA.dirOf(e) === OFA.dirOf(s));
  if (near) return `next to the owned file ${near}`;
  if (/^(plugin|scripts)\//.test(low)) return 'a non-guard file under plugin/ or scripts/';
  return null;
}

/**
 * GRANT-FOLLOW-1: the owned source file the test `s` belongs to by name, or null. The test is <stem>.test.<ext> (or
 * .spec.) and the owned file <stem>.<js|mjs|cjs|ts|...> (not itself a test), and the test sits in the repo layout
 * tests/<dir>/__tests__/ for plugin/scripts/<dir>/ (lib, cli and the hook scripts alike), in <dir>/__tests__/ or in
 * <dir>/ itself. No other test file qualifies (a different stem, an .e2e. middle part, another folder).
 * @param {object} task
 * @param {string} s a normalised path
 */
function followOnSource(task, s) {
  const low = String(s ?? '').toLowerCase();
  const m = TEST_NAME.exec(low.split('/').pop());
  if (!m) return null;
  const stem = m[1];
  const dir = OFA.dirOf(low);
  for (const e of task?.owned_files ?? []) {
    const o = OFA.norm(e);
    if (!o || o.endsWith('/')) continue;
    const name = o.toLowerCase().split('/').pop();
    if (!SOURCE_EXT.test(name) || TEST_NAME.test(name) || name.replace(SOURCE_EXT, '') !== stem) continue;
    const sd = OFA.dirOf(o);
    const mirrored = `tests/${sd.replace(/^plugin\/scripts\//, '')}__tests__/`;
    if (dir === mirrored || dir === `${sd}__tests__/` || dir === sd) return o;
  }
  return null;
}

/**
 * GRANT-FOLLOW-1: why a non-protected path is a safe follow-on of the task, or null: the test of an owned source file
 * (followOnSource) or the task's own changelog fragment. Never a protected path, a red team test, a *.baseline.json
 * or a guard test (tests/guards/, a GUARD_NAME test name; the hard list is decided before this is asked).
 */
function followOnReason(task, s, protectedPaths, { config, readText } = {}) {
  if (OFA.isProtected(s, protectedPaths) || RED_TEAM.test(s) || BASELINE.test(s) || G.isMigrationPath(s, config?.migrations)) return null;
  const CF = require('./changelogFrag.js');
  if (CF.isFragment(s)) {
    const own = String(task?.id ?? '').toLowerCase();
    return own && s.toLowerCase() === `changelog.d/${own}.md` ? `${OWN_CHANGELOG}: the task's own changelog fragment` : null;
  }
  // Fix round 1 (M1): a guard test is guard work: tests/guards/, and a guard-named test (GUARD_NAME: a hook-*.mjs
  // script's test included) keep their earlier decision, never the follow-on label.
  if (GUARD_TESTS.test(s) || GUARD_NAME.test(s.split('/').pop())) return null;
  // OWNED-FILES-AUTO-1: only a file in a test folder or with a test name goes further, so no other path costs a read.
  const isTest = TEST_NAME.test(s.split('/').pop());
  if (!isTest && !TEST_FOLDER.test(s)) return null;
  if (neverAutoFor(task, s, { config, readText })) return null;
  if (!isTest) return `${TESTS_ONLY}: a file only tests use (a helper, fixture or snapshot in a test folder)`;
  const src = followOnSource(task, s);
  if (src) return `${FOLLOW_ON_TEST}: the test of the owned file ${src}`;
  const imported = importedOwned(task, s, { readText });
  return imported ? `${FOLLOW_ON_TEST}: a test that imports the owned file ${imported}` : null;
}

/** The text of the file `p` in the folder `dir`, or null when it is not there; any other read error throws. */
function diskText(dir, p) {
  try {
    return require('node:fs').readFileSync(require('node:path').join(dir, p), 'utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(e?.code)) return null;
    throw e;
  }
}

/** The branch checked out in the work tree `dir` (its HEAD file, no process), or null when there is none to read. */
function checkedOutBranch(dir) {
  const fs = require('node:fs');
  const path = require('node:path');
  try {
    let git = path.join(dir, '.git');
    if (fs.statSync(git).isFile()) git = path.resolve(dir, /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(git, 'utf8'))[1]);
    return /^ref: refs\/heads\/(.+?)\s*$/.exec(fs.readFileSync(path.join(git, 'HEAD'), 'utf8'))?.[1] ?? null;
  } catch {
    return null; // error-ignored: an unknown branch is not the task's own, so the file is read from the task's branch
  }
}

/** The text of `p` on `branch`, or null when the branch or the file is not there; every other answer of git throws. */
function branchText(root, branch, p) {
  const spec = `refs/heads/${branch}:${p}`;
  if (/[\0\r\n]/.test(spec)) throw new Error('not one line');
  const r = require('node:child_process').spawnSync('git', ['--no-optional-locks', 'cat-file', '--batch'], {
    cwd: root,
    input: `${spec}\n`,
    stdio: ['pipe', 'pipe', 'ignore'],
    maxBuffer: 32 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });
  if (r.error || r.status !== 0) throw r.error ?? new Error(`git cat-file: exit ${r.status}`);
  const nl = r.stdout.indexOf(10);
  const head = r.stdout.subarray(0, nl).toString('utf8');
  if (head === `${spec} missing`) return null;
  const size = / blob (\d+)$/.exec(head)?.[1];
  if (size == null) throw new Error('git cat-file: not a file');
  return r.stdout.subarray(nl + 1, nl + 1 + Number(size)).toString('utf8');
}

/**
 * OWNED-FILES-AUTO-2: the default file reader of a decision, (p, { mainOnly }) => text, or null when the file is not
 * there; a failed read throws. The delivered text is what counts: in a work tree on the task's own branch the file on
 * disk, else the file on that branch, never the main tree's copy. A task with no branch yet (at add) reads the main tree.
 * `mainOnly` always reads the main tree (the guard registry and package.json: a track must not take a test off the
 * registry in its own worktree). QUEUE_GIT (tests) replaces both trees. Each file is read once per reader.
 * @param {object|null} task
 * @param {{ git?: (root: string, branch: string, p: string) => string|null, roots?: { main: string, tree: string } }} o
 */
function repoReader(task, { git = branchText, roots } = {}) {
  const branch = typeof task?.branch === 'string' ? task.branch.trim() : '';
  const seen = new Map();
  return (p, { mainOnly = false } = {}) => {
    const key = `${mainOnly} ${p}`;
    if (!seen.has(key)) {
      const own = process.env.QUEUE_GIT;
      const r = roots ?? (own ? { main: own, tree: own } : require('./projectRoot.js').roots());
      let text;
      if (mainOnly || !branch) text = diskText(r.main, p);
      else text = checkedOutBranch(r.tree) === branch ? diskText(r.tree, p) : git(r.main, branch, p);
      seen.set(key, text);
    }
    return seen.get(key);
  };
}

/**
 * OWNED-FILES-AUTO-2: does the text of a test or helper reach auth or RLS code? Fails closed on one simple rule: an auth
 * or RLS word anywhere in it (so vi.mock, jest.requireActual, new URL and a renamed require count, and a comment too), or
 * a string that a tsconfig alias turns into such a path. \x and \u escapes are read as the character they stand for.
 * Limits: a path put together at run time, a re-export through a file with a neutral name, and an alias that is not in
 * the root tsconfig.json itself (extends, a bundler config).
 */
function reachesAuth(text, s, tsPaths) {
  const plain = text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|u\{0*([\da-f]{1,5})\})/gi, (_all, a, b, c) => String.fromCodePoint(parseInt(a ?? b ?? c, 16)));
  if (hasAuthWord(plain)) return true;
  if (!tsPaths) return false;
  const CP = require('./contextPack.js');
  // A lookahead, so a quote that ends one string and starts no other never hides the next one.
  for (const m of plain.matchAll(/(['"`])(?=([^'"`\s]+)\1)/g))
    if (CP.resolveRanked(s, m[2], () => true, tsPaths).some((r) => isAuthPath(r.path))) return true;
  return false;
}

const AUTH_TEST = 'a test that names auth or RLS code';
const MAIN_ALIAS_AUTH = 'a test that names auth or RLS code by a path alias on main';

/**
 * OWNED-FILES-AUTO-1: the owned files the test or helper `s` imports directly, and whether it reaches auth or RLS code
 * (reachesAuth). Read with lib/contextPack.js (import, export from, require() and import() with a string literal;
 * relative paths and the aliases in the root tsconfig.json), so it holds for any project. An owned folder counts. A file
 * that is not there or cannot be read throws: what it imports is unknown.
 * ALIAS-READ-1: a track can take an alias out of its own tsconfig.json, so main's aliases count for auth too. `auth` is
 * the reason, or null; a hit by main's aliases alone has its own (MAIN_ALIAS_AUTH), which only adds the security review.
 * @param {{ readText?: (p: string, o?: { mainOnly?: boolean }) => string|null }} o readText: the file reader (default repoReader)
 * @returns {{ auth: string|null, owned: { path: string, entry: string }[] }}
 */
function importsOf(task, s, { readText } = {}) {
  const read = readText ?? repoReader(task);
  const text = read(s);
  if (typeof text !== 'string') throw new Error(`${s} is not there`);
  const entries = (task?.owned_files ?? []).map((e) => OFA.norm(e)).filter(Boolean);
  const CP = require('./contextPack.js');
  const ownConfig = read('tsconfig.json') ?? '';
  const tsPaths = CP.parseTsconfigPaths(ownConfig);
  const has = (p) => OFA.covered(p, entries);
  const owned = [];
  for (const spec of CP.importSpecs(text, null, s)) {
    const hit = CP.resolveRanked(s, spec, has, tsPaths).find((r) => !r.parent);
    if (hit) owned.push({ path: hit.path, entry: entries.find((e) => OFA.covered(hit.path, [e])) });
  }
  if (reachesAuth(text, s, tsPaths)) return { auth: AUTH_TEST, owned };
  try {
    const mainConfig = read('tsconfig.json', { mainOnly: true }) ?? '';
    if (mainConfig !== ownConfig && reachesAuth(text, s, CP.parseTsconfigPaths(mainConfig))) return { auth: MAIN_ALIAS_AUTH, owned };
  } catch {
    // error-ignored: main cannot be read, so the track's own aliases decide alone, as before
  }
  return { auth: null, owned };
}

/** The first owned file (or folder) the test `s` imports directly, or null. An unreadable test imports nothing: no grant. */
function importedOwned(task, s, o = {}) {
  if (!TEST_NAME.test(String(s ?? '').split('/').pop())) return null;
  try {
    return importsOf(task, s, o).owned[0]?.entry ?? null;
  } catch {
    return null; // error-ignored: a test that cannot be read is not known to import an owned file, so no automatic grant
  }
}

/**
 * Is the path (or import specifier) about auth or RLS (row level security), by a word in it? Fails closed: every word
 * with "auth" in it but the writer kind (AUTHOR_WORD), and every word with "rls" in it but "urls". Documentation is
 * exempt by its extension only.
 */
function isAuthPath(p) {
  return !DOC_EXT.test(p) && hasAuthWord(p);
}

/** isAuthPath's word test alone, for a path or a whole text. */
function hasAuthWord(text) {
  const words = require('./catalogIndex.js').splitWords(text);
  return (
    words.some((w) => (w.includes('auth') && !AUTHOR_WORD.test(w)) || w.replace(/urls/g, '').includes('rls')) ||
    words.join('').includes('rowlevelsecurity')
  );
}

/**
 * The test files a registered guard command runs, lower case: [] for a static checker (it runs no test), or null when
 * the command does not say. Only two shapes are read, on purpose: a known test runner followed by nothing but plain test
 * file paths, and one static checker, directly or as an npm script without pre and post scripts. Anything else (a folder,
 * glob, option, name filter, `file::case`, `cd`, a chained command, another script) is null, never a guess.
 * @param {(p: string) => string|null} read the reader for package.json
 */
function guardCommandFiles(command, read) {
  if (typeof command !== 'string') return null;
  const cmd = command.trim().replace(/[ \t]+/g, ' ');
  const run = TEST_RUN.exec(cmd);
  if (run) {
    const files = run[1].split(' ').map((w) => OFA.norm(w));
    return files.every((f) => PLAIN_PATH.test(f) && TEST_NAME.test(f.split('/').pop())) ? files.map((f) => f.toLowerCase()) : null;
  }
  if (STATIC_CHECK.test(cmd)) return [];
  const name = /^npm run ([\w:-]+)$/.exec(cmd)?.[1];
  if (!name) return null;
  const scripts = parseJson(read('package.json') ?? '{}')?.scripts ?? {};
  const chained = scripts[`pre${name}`] != null || scripts[`post${name}`] != null;
  return !chained && typeof scripts[name] === 'string' && STATIC_CHECK.test(scripts[name].trim()) ? [] : null;
}

/** The guards of the registry in the main tree and the reader for its other files. Throws on a registry it cannot read. */
function readGuards(config, readText) {
  const GR = require('./guardRegistry.js');
  const file = OFA.norm(require('./store/families.js').treeFileOf('guards', config ?? {}) || GR.DEFAULT_FILE);
  const reader = readText ?? repoReader(null);
  const read = (p) => reader(p, { mainOnly: true });
  const { registry, error } = GR.parse(read(file));
  if (error) throw new Error(error);
  return { guards: registry.guards, read };
}

/**
 * The words of a command, lower case, with those of every package script it may run (any word that is a script's name, so
 * options before the name do not matter). A static checker's globs are the files it reads, not its script: left out.
 */
function commandWords(command, scripts, seen = new Set()) {
  const cmd = String(command ?? '').trim();
  const checker = STATIC_CHECK.test(cmd);
  const words = cmd.split(/[\s"'`=;&|()]+/).filter((w) => w && !(checker && w.includes('*')));
  const out = words.map((w) => OFA.norm(w).toLowerCase());
  if (!/\b(?:npm|pnpm|yarn|bun)\b|--run\b/.test(cmd)) return out;
  for (const w of words)
    for (const name of [`pre${w}`, w, `post${w}`])
      if (typeof scripts[name] === 'string' && !seen.has(name)) out.push(...commandWords(scripts[name], scripts, seen.add(name)));
  return out;
}

/** The scripts of package.json, {} when it is missing or broken: the guard commands' own words are still compared. */
function packageScripts(read) {
  try {
    return parseJson(read('package.json') ?? '{}')?.scripts ?? {};
  } catch {
    return {}; // error-ignored: a broken package.json is no reason to ask the owner about every file
  }
}

/**
 * Why `s`, no test, is a guard script: a word of a registered guard's command or runner (commandWords) has the file's
 * name as its last path part, without the extension, with another code extension or as a glob, or the guard's fixture is or holds the file.
 * The folder is not compared, so a file of the same name elsewhere is asked too. Else null: a command that cannot be
 * read is no reason to stop a source file, so unlike registeredGuard an unknown one is not. A folder in a command does
 * not count, and a file the script imports is not looked up. Throws on a registry it cannot read.
 */
function guardScript(s, config, readText) {
  const { guards, read } = readGuards(config, readText);
  if (!guards.length) return null;
  const key = s.toLowerCase();
  const base = key.split('/').pop();
  const stem = base.replace(/(?<=.)\.[^.]*$/, '');
  const scripts = packageScripts(read);
  const CODE_EXT = /\.[cm]?[jt]sx?$/;
  const names = (word) => {
    const w = word.replace(/\{[^}]*\}|\[[^\]]*\]/g, '*'); // braces and brackets as "any": wider, never narrower
    const last = w.split('/').pop();
    // A TypeScript guard is often run by its built name (dist/check.js for src/check.ts): a code extension of the word
    // and of the file are left out together.
    const code = CODE_EXT.test(last) && CODE_EXT.test(base) ? last.replace(CODE_EXT, '') : null;
    if (last === base || last === stem || code === stem) return true;
    const glob = w.search(/[*?]/);
    if (glob < 0) return false;
    // A last part of wildcards alone (scripts/*) names no file: only its folder counts.
    const matches = (pattern, name) => /\w/.test(pattern ?? '') && /[*?]/.test(pattern) && G.globMatch(pattern, name);
    return matches(last, base) || matches(code, stem) || (w.lastIndexOf('/', glob) > 0 && key.startsWith(w.slice(0, w.lastIndexOf('/', glob) + 1)));
  };
  for (const g of guards) {
    const fixture = OFA.norm(g.fixture ?? '').replace(/\/$/, '').toLowerCase();
    if ((fixture && (key === fixture || key.startsWith(`${fixture}/`))) || [g.command, g.runner].some((c) => commandWords(c, scripts).some(names)))
      return 'a guard script (named in the guard registry)';
  }
  return null;
}

/**
 * Why the test-folder path or test `s` is (or may be) a guard test of the registry, or null. Every entry counts, a
 * retired one too, with its command, its runner (OWNED-FILES-AUTO-2) and its fixture. A test runner takes a path as a
 * part of the full path, so a match is by substring; the snapshot of a guard test counts as the test. A fixture that is
 * no plain path (a glob, braces, brackets) may name any test. Throws on a registry or package.json it cannot read.
 */
function registeredGuard(s, config, readText) {
  const { guards, read } = readGuards(config, readText);
  const key = s.toLowerCase().replace(/(^|\/)__snapshots__\//g, '$1');
  let unknown = null;
  for (const g of guards) {
    const runs = [g.command, g.runner].filter((c) => c != null && c !== '').map((c) => guardCommandFiles(c, read));
    const fixture = g.fixture == null || g.fixture === '' ? null : require('node:path').posix.normalize(OFA.norm(g.fixture)).replace(/\/$/, '').toLowerCase();
    if ([...runs.flatMap((f) => f ?? []), ...(fixture ? [fixture] : [])].some((f) => key.includes(f))) return 'a guard test (named in the guard registry)';
    if (runs.includes(null) || (fixture != null && !PLAIN_PATH.test(fixture))) unknown ??= g.id ?? 'without an id';
  }
  return unknown && `maybe a guard test (the guard registry entry ${unknown} does not name its test files by exact path)`;
}

/**
 * OWNED-FILES-AUTO-1 (owner 22.12, for any project): why a path is never granted automatically, also when it imports an
 * owned file, or null: a migration (the project's migrations.folder too), an auth or RLS file (isAuthPath), and a guard
 * (tests/guards/, or a test or script the guard registry names: registeredGuard, guardScript). A registry that cannot be
 * read counts every file as one.
 */
function neverAutoReason(p, { config, readText } = {}) {
  const s = OFA.norm(p);
  if (G.isMigrationPath(s, config?.migrations)) return 'a migration';
  if (isAuthPath(s)) return 'an auth or RLS file';
  if (GUARD_TESTS.test(s)) return 'a guard test';
  const test = AA.isTrackTest(s) || TEST_NAME.test(s.split('/').pop()) || TEST_FOLDER.test(s);
  try {
    return test ? registeredGuard(s, config, readText) : guardScript(s, config, readText);
  } catch {
    return `maybe a guard ${test ? 'test' : 'script'} (the guard registry cannot be read)`; // error-ignored: fails closed, no automatic grant
  }
}

/**
 * neverAutoReason for the path and, for a test or any file in a test folder (a helper too, OWNED-FILES-AUTO-2), for what
 * it tests: the owned source it matches by name, every owned file it imports, and auth or RLS code it reaches
 * (reachesAuth: a plain test name says nothing about src/auth/session.ts). A file that is not there or cannot be read
 * has a reason too, so it is never an automatic grant.
 */
function neverAutoFor(task, s, { config, readText } = {}) {
  const read = readText ?? repoReader(task);
  const own = neverAutoReason(s, { config, readText: read });
  if (own || !(TEST_NAME.test(s.split('/').pop()) || TEST_FOLDER.test(s))) return own;
  try {
    const { auth, owned } = importsOf(task, s, { readText: read });
    for (const src of [followOnSource(task, s), ...owned.map((x) => x.path)]) {
      const why = src && neverAutoReason(src, { config, readText: read });
      if (why) return `a test of ${src}, ${why}`;
    }
    return auth;
  } catch {
    return 'a test that cannot be read'; // error-ignored: fails closed, what it tests is unknown
  }
}

/**
 * OWNED-FILES-AUTO-1 (cli/add.mjs ownTestFiles): why the test `s` goes into the new task's owned_files at add, or null.
 * It must be the test of ONE owned source by name AND place (followOnSource) or by name and import, and the decision
 * must grant it automatically: never another active task's file, a hotspot, a guard, red team, auth or RLS test, and
 * nothing for a proposal or with merge.autoAgreed off.
 */
function testAtAdd(task, s, ctx = {}) {
  const base = s.split('/').pop();
  const m = TEST_NAME.exec(base);
  if (!m || RED_TEAM.test(s) || GUARD_NAME.test(base) || !AA.on(ctx.config) || !AA.agreed(task)) return null;
  const stem = m[1].toLowerCase();
  const sources = (task?.owned_files ?? []).map((e) => OFA.norm(e)).filter((e) => {
    const name = e.toLowerCase().split('/').pop();
    return SOURCE_EXT.test(name) && !TEST_NAME.test(name) && name.replace(SOURCE_EXT, '') === stem;
  });
  // The name first: add asks about every test file of the project, and only a match is worth reading the registry for.
  if (!sources.length || neverAutoFor(task, s, ctx)) return null;
  const src = followOnSource({ owned_files: sources }, s) ?? importedOwned({ owned_files: sources }, s, ctx);
  if (!src || forbidsChange(task, s)) return null;
  const d = grantDecision(task, s, ctx);
  return isAutoGrant(d) ? `${FOLLOW_ON_TEST}: the test of the owned file ${src}` : null;
}

/**
 * FRICTION-SMALL-1: the owned file whose guard a ratchet baseline `s` (<dir>/<stem>.baseline.json) belongs to, or null:
 * an owned file <dir>/<stem>.<ext> next to it (the guard test or scan that reads it, such as wallClockBound.test.mjs),
 * or an owned source file whose test would sit there (followOnSource with <stem>.test.js: the task follows that guard).
 * @param {object} task
 * @param {string} s a normalised path
 */
function baselineGuard(task, s) {
  const low = String(s ?? '').toLowerCase();
  const m = /^(.+)\.baseline\.json$/.exec(low.split('/').pop());
  if (!m) return null;
  const stem = m[1];
  const dir = OFA.dirOf(low);
  for (const e of task?.owned_files ?? []) {
    const o = OFA.norm(e);
    if (!o || o.endsWith('/')) continue;
    const ol = o.toLowerCase();
    const name = ol.split('/').pop();
    if (OFA.dirOf(ol) === dir && name.startsWith(`${stem}.`) && !BASELINE.test(name)) return o;
  }
  return followOnSource(task, `${dir}${stem}.test.js`);
}

/** GRANT-FOLLOW-1: is `s` a changelog fragment of another task (changelog.d/<other id>.md)? */
function otherFragment(task, s) {
  if (!require('./changelogFrag.js').isFragment(s)) return false;
  return s.toLowerCase() !== `changelog.d/${String(task?.id ?? '').toLowerCase()}.md`;
}

/**
 * CLAIM-SSOT-1: the paths another task holds against a grant: its claim now (lib/logic/conflicts.js effectiveClaims, the
 * same as fill: [] when parked or an idle merged partial, the branch diff for a review task with no agent, [] when
 * merged and its branch is gone) plus its shared_patch (its own rule, as before), none when it has released its files.
 * WHY: fill let track B start on a file task A had released, then `edit B --add-files` refused it as A's.
 * Not the same helper as lib/gateQueue.js heldBy (cicd-RV23 review note): that one lists the live holders of gate
 * slots, this one a task's file claims; only the name is shared, so there is nothing to fold.
 */
function heldBy(x) {
  const C = require('./logic/conflicts.js');
  if (C.releasedNow(x)) return [];
  return [...C.effectiveClaims(x), ...(x.shared_patch ?? [])];
}

/**
 * The one decision: grant, ask the owner, or refuse, with one reason line.
 * @param {object} task the task (id, status, title, mission, bonus, owned_files, shared_patch, approved_by, added_by)
 * @param {string} path a repo-relative path (normalised here)
 * @param {{ tasks?: object[], protectedPaths?: string[], isHotspot?: (p: string) => boolean, config?: object, existsAtBase?: (p: string) => boolean, diff?: string }} ctx
 *   tasks: the queue's tasks (another active task's files are refused); existsAtBase: as ownedFilesAdd.mustConfirm
 *   (default: every file exists, so a new file in the code folder is decided by the rules below, never as free).
 *   diff (GRANT-TIER-1, optional): the branch's unified diff (receive). With it, the `text-edit` rule decides an
 *   instruction or doc file before the hard ask (textEditCheck); without it every caller decides as before.
 * @returns {{ decision: 'grant'|'ask'|'refuse', reason: string, rule: string, lines?: number }}
 */
function grantDecision(task, path, ctx = {}) {
  const { tasks = [], protectedPaths, isHotspot = () => false, config, existsAtBase = () => true, diff, readMission } = ctx;
  let { readText } = ctx;
  const s = OFA.norm(path);
  const bad = OFA.pathError(s);
  if (bad) return { decision: REFUSE, reason: bad, rule: 'path' };
  if (OFA.covered(s, [...(task?.owned_files ?? []), ...(task?.shared_patch ?? [])])) return { decision: GRANT, reason: 'already owned by the task', rule: 'owned' };
  if (isHotspot(s)) return { decision: REFUSE, reason: 'a hotspot: no task owns one (hotspot_patch, or a WIRE line in the report)', rule: 'hotspot' };
  const holder = (tasks ?? []).find(
    (x) => x && x.id !== task?.id && G.ACTIVE_OWNER_STATUSES.includes(x.status) && heldBy(x).some((e) => OFA.overlap(e, s)),
  );
  if (holder) return { decision: REFUSE, reason: `owned by the active task ${holder.id}: write a WIRE line in the report, or wait until ${holder.id} is merged`, rule: 'other-task' };
  readText ??= repoReader(task); // one reader for the whole decision: each file is read once
  if (s.endsWith('/')) return { decision: ASK, reason: 'a folder: a track adds files only, a folder needs the owner\'s yes', rule: 'folder' };
  // GRANT-AUTO-3: a link is judged by the file it really is, and one that leads outside the repo asks.
  const realPath = ctx.realPath ?? repoRealPath(task);
  const real = realPath(s);
  if (real == null) return { decision: ASK, reason: "the path leads outside the repo, or its link cannot be resolved: it needs the owner's yes", rule: 'link' };
  const isLink = (to) => to != null && to.toLowerCase() !== s.toLowerCase();
  // A path judged by its own name: its link is not followed again, but one on the task's branch is still seen.
  const asNamed = { ...ctx, readText, realPath: (p, o = {}) => (o.branch && !o.follow ? realPath(p, { branch: true }) : p) };
  // REVIEW-GATE-GRANT-1: a link to a review-grant file is one too, so receive and reviewer-security see it.
  const linkGrant = (to, d) => ({ ...d, reason: `${REVIEW_GRANT_RULE}: a link to ${to}: ${d.reason.slice(REVIEW_GRANT_RULE.length + 2)}` });
  if (isLink(real)) {
    const d = grantDecision(task, real, asNamed);
    if (d.decision !== GRANT) return { ...d, reason: `a link to ${real}: ${d.reason}` };
    if (d.rule === REVIEW_GRANT_RULE) {
      const own = grantDecision(task, s, asNamed);
      return own.decision === GRANT ? linkGrant(real, d) : own;
    }
  }
  // The same for a link that is only on the task's branch, asked right before a grant by the path's own name. A target the
  // owner would be asked about is a review-grant too: no new question, but reviewer-security sees it. So is one that cannot
  // be read or leads out of the repo (another spelling of a path in it looks like that). Any other target keeps that grant.
  // A path that is no link costs one git read.
  const granted = (own) => {
    const to = realPath(s, { branch: true, follow: true });
    if (to == null) return { decision: GRANT, reason: `${REVIEW_GRANT_RULE}: on the task's branch the path could not be followed inside the repo (a link that leads out of it, or a failed read); checked by reviewer-security at receive`, rule: REVIEW_GRANT_RULE };
    const d = isLink(to) ? grantDecision(task, to, asNamed) : null;
    if (d?.decision === ASK) return { decision: GRANT, reason: `${REVIEW_GRANT_RULE}: a link to ${to}: ${d.reason}; checked by reviewer-security at receive`, rule: REVIEW_GRANT_RULE };
    return d?.rule === REVIEW_GRANT_RULE ? linkGrant(to, d) : own;
  };
  // GRANT-AUTO-3: the text of a mission that is a file, so the rules read what it names and forbids.
  const full = withMissionText(task, readMission ?? repoMission);
  const review = (o = {}) => reviewGrant(full, s, { config, protectedPaths, readText, realPath, ...o });
  const reviewed = (why) => ({ decision: GRANT, reason: `${REVIEW_GRANT_RULE}: ${why}, checked by reviewer-security at receive`, rule: REVIEW_GRANT_RULE });
  // GRANT-TIER-1: before the hard ask (CLAUDE.md is a protected bare name on the hard list), a small text edit to an
  // instruction or doc file the mission names is granted from the diff. Its "no" falls through to the rules below.
  const te = textEditCheck(task, s, { diff, protectedPaths, config, readMission });
  if (te?.grant) return granted({ decision: GRANT, reason: te.reason, rule: TEXT_EDIT_RULE, lines: te.lines });
  const hard = hardReason(s, protectedPaths);
  if (hard) {
    // The exception needs an owner approval on record and a mission that names the file in a sentence that does not
    // forbid changing it (review M1, round 2: "do not touch X" names X to keep it out).
    if (AA.on(config) && ownerApproved(task) && AA.missionNames(full, s) && !forbidsChange(full, s, { strict: true }))
      return granted({ decision: GRANT, reason: `named in the mission of an owner-approved task (${hard})`, rule: 'owner-approved' });
    // GRANT-AUTO-3: a doc the text-edit rule said no to (te) stays the owner's, as before.
    if (!te && review()) return reviewed(hard);
    return { decision: ASK, reason: `${hard}: it needs the owner's yes`, rule: 'hard' };
  }
  // GRANT-FOLLOW-1: another task's changelog fragment is that task's entry, never this one's to add.
  if (otherFragment(task, s))
    return { decision: ASK, reason: "another task's changelog fragment: a track writes only changelog.d/<its id>.md; it needs the owner's yes", rule: 'other-changelog' };
  // GRANT-FOLLOW-1: the matching test and the own fragment (non-protected only) are granted by rule and logged.
  if (AA.on(config) && AA.agreed(task)) {
    const follow = followOnReason(task, s, protectedPaths, { config, readText });
    if (follow) return granted({ decision: GRANT, reason: follow, rule: FOLLOW_ON_RULE });
  }
  if (!OFA.mustConfirm(s, OFA.protectedList(protectedPaths), { existsAtBase }))
    return granted({ decision: GRANT, reason: OFA.isProtected(s, protectedPaths) ? 'a new file in the code folder' : 'not protected', rule: 'free' });
  if (!AA.on(config)) return { decision: ASK, reason: "merge.autoAgreed off: a protected path needs the owner's yes", rule: 'setting-off' };
  // A proposal (or a cancelled task) is not agreed work: its protected files wait for the owner (review M2, round 2), so
  // a track's own proposal gets no plugin/ file before the owner approves it.
  if (!AA.agreed(task)) return { decision: ASK, reason: "a proposal, not agreed work yet: a protected path needs the owner's yes", rule: 'not-agreed' };
  // GRANT-FOLLOW-1: a protected ratchet baseline is never granted as plausible (it sits in a test folder): guard work.
  // FRICTION-SMALL-1: except to the task that owns (or follows) the guard the baseline belongs to; the merge is then the
  // check (lib/ratchetMerge.js checkBaselinesAtMerge: a lowered count passes, a raised one stops for the owner).
  if (BASELINE.test(s)) {
    const guard = baselineGuard(task, s);
    if (guard) return granted({ decision: GRANT, reason: `${BASELINE_GUARD}: the ratchet baseline of ${guard}; the merge stops a raised count`, rule: BASELINE_GUARD });
    return { decision: ASK, reason: "a ratchet baseline (*.baseline.json): a loosened one looks like a tightened one; it needs the owner's yes", rule: 'baseline' };
  }
  // OWNED-FILES-AUTO-1 (owner 22.12): a protected auth or RLS file the mission does not name is never granted as
  // plausible. GRANT-AUTO-3: a guard test or script, and a test that reaches auth code or cannot be read, is a
  // review-grant (the released rules granted it outright).
  const never = neverAutoFor(task, s, { config, readText });
  const why = plausibleReason(full, s, { diff });
  if (never) {
    if (ownerApproved(task) && AA.missionNames(full, s) && !forbidsChange(full, s, { strict: true }))
      return granted({ decision: GRANT, reason: `named in the mission of an owner-approved task (${never})`, rule: 'owner-approved' });
    if (!te && review({ anyKind: why != null })) return reviewed(never);
    // ALIAS-READ-1: an alias only main has never turns a grant into a question.
    if (why && never === MAIN_ALIAS_AUTH) return reviewed(never);
    // GRANT-AUTO-3: an auth, RLS or migration file of the project that is only named (no owner approval) is granted as the
    // released rules did, and reviewer-security checks it.
    if (why === NAMED && (isAuthPath(s) || G.isMigrationPath(s, config?.migrations)) && realPath(s, { branch: true }) != null)
      return reviewed(`${never}, ${NAMED}`);
    return { decision: ASK, reason: `${never}: never an automatic grant, it needs the owner's yes`, rule: 'never-auto' };
  }
  // GRANT-ASK-LESS-1: a data file in the code folder is never a plain plausible grant, so a ban holds and a reviewer sees it.
  if (why && !isCodeData(s)) return granted({ decision: GRANT, reason: why, rule: 'plausible' });
  if (!te && review()) return reviewed(why ? `a data file in the code folder (${why})` : 'a protected file the task does not name, test or sit next to');
  if (why) return { decision: ASK, reason: "a data file in the code folder that the mission forbids, or whose mission or link cannot be read: it needs the owner's yes", rule: 'not-plausible' };
  return { decision: ASK, reason: "a protected path the task does not name, test or sit next to: it needs the owner's yes", rule: 'not-plausible' };
}

/** Is this a grant the owner did not give (an automatic grant that must be logged)? */
function isAutoGrant(d) {
  return !!d && d.decision === GRANT && d.rule !== 'owned' && d.rule !== 'free';
}

/**
 * The paths a mission names, split by decision, for the owned-files question at add and start: `grant` and `refuse`
 * never become a question, only `ask` does. A folder never reaches here (lib/startChecks.js protectedNamedPaths keeps
 * files only).
 * @returns {{ grant: {path: string, reason: string}[], ask: string[], refuse: {path: string, reason: string}[] }}
 */
function splitNamed(task, files, ctx = {}) {
  const out = { grant: [], ask: [], refuse: [] };
  for (const f of files ?? []) {
    const d = grantDecision(task, f, ctx);
    if (d.decision === REFUSE) out.refuse.push({ path: f, reason: d.reason });
    else if (d.decision === ASK) out.ask.push(f);
    else if (isAutoGrant(d)) out.grant.push({ path: f, reason: d.reason });
  }
  return out;
}

/**
 * GRANT-TIER-1 (receive): the protected files the branch changes that the task does not own (and no other active task
 * owns; ownedFilesAdd.missingProtected) that the `text-edit` rule grants from the diff, each with its reason and its
 * number of changed lines. Receive adds them to owned_files, logged as an automatic grant (cli/merge/receive.mjs).
 * @param {object} task
 * @param {string[]} changed the branch's changed paths
 * @param {{ diff: string, tasks?: object[], protectedPaths?: string[], config?: object, isHotspot?: (p: string) => boolean, readMission?: (mission: string) => string|null }} ctx
 * @returns {{ path: string, reason: string, lines: number }[]}
 */
function ruleGrants(task, changed, ctx = {}) {
  if (!task || typeof ctx.diff !== 'string') return [];
  const out = [];
  for (const p of OFA.missingProtected(task, changed, { tasks: ctx.tasks ?? [], protectedPaths: ctx.protectedPaths ?? [] })) {
    const d = grantDecision(task, p, ctx);
    if (d.decision === GRANT && d.rule === TEXT_EDIT_RULE) out.push({ path: p, reason: d.reason, lines: d.lines ?? 0 });
  }
  return out;
}

/**
 * GRANT-TIER-1 (a later receive, after a fix round): the files an earlier receive granted by the `text-edit` rule (the
 * remark, ownedFilesAdd.grantedOf) that the branch still changes but that no longer fit the rule (more lines, a rule
 * word). Receive takes them back, so the OWNER question asks for them as for any other protected file. A file the owner
 * added himself (an add remark by the owner) is left alone.
 * @returns {{ path: string, reason: string }[]}
 */
function ruleGrantsBroken(task, changed, ctx = {}) {
  if (!task || typeof ctx.diff !== 'string') return [];
  const changedKeys = new Set((changed ?? []).map((p) => OFA.norm(p).toLowerCase()));
  const notOwner = new Set(OFA.addedDuringTrack(task, { notByOwner: true }).map((p) => p.toLowerCase()));
  const byOwner = new Set(OFA.addedDuringTrack(task).map((p) => p.toLowerCase()).filter((p) => !notOwner.has(p)));
  const out = [];
  for (const g of OFA.grantedOf(task)) {
    const key = g.path.toLowerCase();
    if (!String(g.reason).startsWith(`${TEXT_EDIT_RULE}:`) || !changedKeys.has(key) || byOwner.has(key)) continue;
    if (!(task.owned_files ?? []).some((e) => OFA.norm(e).toLowerCase() === key)) continue;
    const te = textEditCheck(task, g.path, ctx);
    if (!te?.grant) out.push({ path: g.path, reason: te?.reason ?? 'text-edit: no longer a text edit in the diff' });
  }
  return out;
}

/** The receive line for the `text-edit` grants: "GRANTED BY RULE: <id> <file> (<n> lines), ..." with the undo, or null. */
function ruleGrantLine(id, grants, { cli = 'ravenseat' } = {}) {
  if (!grants?.length) return null;
  const list = grants.map((g) => `${g.path} (${g.lines} line${g.lines === 1 ? '' : 's'})`).join(', ');
  return (
    `GRANTED BY RULE: ${id} ${list}: a small text edit to an instruction or doc file the mission names, granted from the ` +
    `diff without the owner (rule text-edit, lib/grantDecision.js; logged as an automatic grant). Read the lines in the ` +
    `diff; to take it back: ${cli} undo (right after this receive), or ${cli} edit ${id} --files <the list without it>.`
  );
}

/** The archived tasks. Throws on an archive that cannot be read, so receive says it could not name the grants. */
function archivedTasks() {
  const got = require('./queueArchive.js').load(require('./queueConfig.js').dataFolder());
  if (got.state === 'broken') throw new Error(got.error);
  return got.tasks;
}

/**
 * ALIAS-READ-1: the tasks packed into `task` (merged_from), and theirs. `batch pack` copies a part's files, not its
 * remarks, so a grant stays recorded on the part. An id that is no task (a folded plan item) is left out.
 */
function packedParts(task, tasks, archive) {
  const seen = new Set([task?.id]);
  const out = [];
  let old = null;
  const walk = (t) => {
    for (const id of Array.isArray(t?.merged_from) ? t.merged_from : []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const part = tasks.find((x) => x?.id === id) ?? (old ??= archive()).find((x) => x?.id === id);
      if (!part) continue;
      out.push(part);
      walk(part);
    }
  };
  walk(task);
  return out;
}

/**
 * GRANT-AUTO-3 (receive): the task's review-grants, one per path: those in the grant remarks (ownedFilesAdd.grantedOf) of
 * the task and of the tasks packed into it (packedParts), and the changed protected files the rule grants now (autoGrant,
 * receive's lib/autoAgreed.js grantFor).
 * @param {object} task
 * @param {string[]} changed the branch's changed paths
 * @param {{ tasks?: object[], protectedPaths?: string[], autoGrant?: ((p: string) => string|null)|null, archive?: () => object[] }} o
 *   archive: the archived tasks, read only for a packed part that is not in `tasks`
 * @returns {{ path: string, reason: string }[]}
 */
function reviewGrants(task, changed, { tasks = [], protectedPaths = [], autoGrant = null, archive = archivedTasks } = {}) {
  const now = OFA.missingProtected(task, changed ?? [], { tasks, protectedPaths }).map((path) => ({ path, reason: autoGrant?.(path) ?? '' }));
  const out = new Map();
  const recorded = [task, ...packedParts(task, tasks, archive)].flatMap((t) => OFA.grantedOf(t));
  for (const g of [...recorded, ...OFA.autoGranted(task, { protectedPaths, autoGrant }), ...now])
    if (String(g.reason).startsWith(`${REVIEW_GRANT_RULE}:`) && !out.has(g.path.toLowerCase())) out.set(g.path.toLowerCase(), { path: g.path, reason: g.reason });
  return [...out.values()];
}

/**
 * GRANT-AUTO-3: what reviewer-security reads about the review-grants (its prompt and the review package), or null when
 * there are none. `grants` null: receive could not read them, so the whole diff is checked.
 * @param {{ path: string, reason: string }[] | null} grants
 */
function reviewGrantBrief(grants) {
  if (grants && !grants.length) return null;
  if (!grants)
    return (
      'REVIEW-GRANT: files may have been granted to this task without the owner, and receive could not name them. Read the ' +
      'whole diff for a change that weakens a guard, a hook, a gate, a test, an access rule or a permission rule.'
    );
  const tests = grants.filter((g) => AA.isTrackTest(g.path) || RED_TEAM.test(g.path) || TEST_FOLDER.test(g.path)).map((g) => g.path);
  return (
    `REVIEW-GRANT: granted to this task without the owner, so you are the check: ${grants.map((g) => g.path).join(', ')}. ` +
    'For each file, say if the change weakens a guard, a hook, a gate, a test, an access rule or a permission rule.' +
    (tests.length ? ` In the test files (${tests.join(', ')}), compare the removed and changed assertions, and say if the test was bent to fit the change.` : '')
  );
}

/**
 * The one line for the protected files the mission named at add (`named_protected`, cli/tasks.mjs; review L2): shown by
 * `ravenseat info <id>` (lib/logic/monitor.js infoView) and at receive next to GRANTED BY RULE. Null when there are none.
 */
function namedProtectedLine(task) {
  const files = (Array.isArray(task?.named_protected) ? task.named_protected : []).filter((x) => typeof x === 'string' && x.trim());
  return files.length ? `named protected: ${files.join(', ')}` : null;
}

module.exports = {
  GRANT,
  ASK,
  REFUSE,
  GRANT_BY,
  REVIEW_GRANT_RULE,
  reviewGrants,
  reviewGrantBrief,
  repoRealPath,
  TEXT_EDIT_RULE,
  TEXT_EDIT_MAX_LINES,
  TEXT_EDIT_WORDS,
  isTextEditFile,
  isDocFile,
  fileDiff,
  textEditWord,
  textEditCheck,
  ruleGrants,
  ruleGrantsBroken,
  ruleGrantLine,
  namedProtectedLine,
  withMissionText,
  hardCode,
  hardReason,
  isSecretFile,
  ownerApproved,
  forbidsChange,
  plausibleReason,
  grantDecision,
  isAutoGrant,
  splitNamed,
  FOLLOW_ON_RULE,
  FOLLOW_ON_TEST,
  OWN_CHANGELOG,
  FOLLOW_ON_REASON,
  followOnSource,
  baselineGuard,
  BASELINE_GUARD,
  followOnReason,
  repoReader,
  importedOwned,
  neverAutoReason,
  neverAutoFor,
  guardCommandFiles,
  isAuthPath,
  testAtAdd,
  otherFragment,
};
