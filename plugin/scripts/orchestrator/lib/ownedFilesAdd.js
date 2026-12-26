// =============================================================
// ownedFilesAdd.js: owned files at add, during the track and at receive (OF-1, plans/friction-log.md FR-40).
//
// Why: CCD-1 and LG-1 were added with owned_files [] and a mission line "ravenseat edit adds them". owned_files is
// locked after the start, and every protected path the branch changes stops the merge, so the track could not add its
// own files and the delivery needed an owner decision for 11 files. Three places close that gap:
//   1. add:     noOwnedFilesWarning, one WARNING for a task with no owned_files: what happens later and the fix, with
//               the protected paths the title or mission names as a ready --files suggestion.
//   2. track:   addFilesPlan, `ravenseat edit <id> --add-files a,b` (cli/taskEdit.mjs). Adding never removes. A track
//               (or the orchestrator) adds a FREE file: repo-relative, never a folder, not a hotspot, not owned by
//               another active task, and not a guard or config file or an existing file in a protected folder (only a
//               NEW file under plugin/scripts/orchestrator/; mustConfirm). Those stay the owner's (`--by owner`). The add is a
//               remark on the task (FILES_ADDED_PREFIX), a changelog entry (editLogged) and a time log row.
//               Decision: a protected path added this way does NOT need the owner again at merge (it is owned, so the
//               merge guard passes, and the review reads the "files added during the track" line). Guard and config
//               files (mustConfirm) are never self-added, so the merge still stops on them.
//   3. receive: receiveLines, the files added during the track, and for protected paths the branch changes and the
//               task still does not own, ONE ready owner command with the exact list (ownerAddCommand).
// GRANT-FILTER-1 (owner 13.12): the grant, ask and refuse rules are one decision, lib/grantDecision.js. addFilesPlan
// takes its refusals from it, and autoGrant (lib/autoAgreed.js grantFor) asks it; every automatic grant is a remark
// (grantedRemark, by auto-grant) and an AUTO-GRANTED line at receive (autoGranted). GRANT-FOLLOW-1: a free path the
// decision grants as a follow-on (the matching test of an owned file, the own changelog fragment) is in `granted` too.
// Pure: no file or process access; the callers pass the task, the queue's tasks and the config lists.
// Tested in lib/__tests__/ownedFilesAdd.test.ts and lib/__tests__/grantDecision.test.ts.
// =============================================================
'use strict';

const G = require('./mergeGuard.js');

/** The remark prefix that records a file added during the track (on the task's remarks, with its time). */
const FILES_ADDED_PREFIX = 'files added during the track:';

/**
 * The protected folder that holds the queue's own source code in the plugin repo. A track may add a NEW file there
 * (one that does not exist at the base, its tests included): an existing module there can carry a rule (queueConfig.js,
 * shellCommands.js, doneCheck.js, merge-track.mjs ...), so it stays the owner's. Everything else that is protected,
 * the installed floor `scripts/orchestrator/` included (hooks, settings, agents, skills, CI, the queue config,
 * manifests and lockfiles, the test, lint and type configs, migrations), stays the owner's. (OF-1 fix round 1, H2.)
 */
const CODE_FOLDERS = Object.freeze(['plugin/scripts/orchestrator/']);
/** Inside CODE_FOLDERS: a file that is itself a guard, a hook or a permission or settings writer stays the owner's. */
const GUARD_NAME = /(guard|hook|permission|settings|secret|sandbox)/i;
/**
 * ADDFILES-SECRET-NARROW-1 (owner 17.12: no new refusals beyond the irreversible): the files a track never adds to its
 * own task, by name: .env and .env.* (not .env.example), .envrc, *.pem, *.key, *.p12, *.pfx, *.jks, *.keystore, ssh keys
 * (id_rsa*, id_dsa*, id_ecdsa*, id_ed25519*), the package-manager and tool credentials files (.npmrc, .netrc, .pypirc, .git-credentials, .pgpass,
 * .yarnrc, .yarnrc.yml, .pnpmfile.cjs), secrets.json and credentials.json. Source and test files about secrets
 * (secret.test.ts, credentials.ts) pass.
 */
const TRACK_SECRET_FILE =
  /(^|\/)(\.env(\.(?!example$)[^/]+)?|\.envrc|[^/]+\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.pgpass|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|secrets\.json|credentials\.json)$/i;
/** A folder of hooks or agent setup anywhere in the path stays the owner's. */
const GUARD_FOLDER = /(^|\/)(hooks|agents|\.claude|\.claude-plugin|\.github|\.husky|\.githooks)\//i;

/**
 * The canonical form of an entry (RV-OF1): forward slashes, no "." segment and no empty segment (`src//a.js` and
 * `./src/./a.js` are `src/a.js`), so the overlap, covered, hotspot, protected and base checks and the stored entry all
 * see one spelling. A leading "/" stays (pathError refuses it as absolute, `//server/x` included), ".." stays (pathError
 * refuses it), and a trailing "/" or "/." keeps the entry a folder.
 */
function norm(p) {
  const s = String(p ?? '')
    .trim()
    .replace(/\\/g, '/');
  const parts = s.split('/');
  const kept = parts.filter((x) => x !== '' && x !== '.');
  if (!kept.length) return '';
  const last = parts[parts.length - 1];
  return (s.startsWith('/') ? '/' : '') + kept.join('/') + (last === '' || last === '.' ? '/' : '');
}

/** Do two ownership entries overlap? "folder/" owns the folder (the rule of lib/logic/conflicts.js fileOverlap). */
function overlap(a, b) {
  const x = norm(a).toLowerCase();
  const y = norm(b).toLowerCase();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.endsWith('/') && y.startsWith(x)) return true;
  if (y.endsWith('/') && x.startsWith(y)) return true;
  return false;
}

/** Is the entry covered by one of the list's entries (the same path, or inside an owned folder)? */
function covered(p, list) {
  const x = norm(p).toLowerCase();
  return (list ?? []).some((e) => {
    const y = norm(e).toLowerCase();
    return y && (y === x || (y.endsWith('/') && x.startsWith(y)));
  });
}

/** The comma list of a --files / --add-files value, normalised, without empties and duplicates. */
function splitFiles(value) {
  const out = [];
  for (const raw of String(value ?? '').split(',')) {
    const p = norm(raw);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** Why the entry is not a repo-relative path a task can own, or null. */
function pathError(p) {
  if (!p) return 'empty';
  if (/^\//.test(p) || /^[A-Za-z]:/.test(p)) return 'not repo-relative (an absolute path)';
  if (p.split('/').includes('..')) return 'not repo-relative (it climbs out with ..)';
  if (/[*?[\]{}]/.test(p)) return 'a glob: name the files or a folder ending in "/"';
  if (/[\0-\x1f]/.test(p)) return 'a control character in the path';
  return null;
}

/** Is the path protected (the configured list plus the floor in lib/mergeGuard.js, or a migration)? */
function isProtected(p, protectedPaths) {
  const s = norm(p);
  if (G.isProtected(s, protectedPaths)) return true;
  if ((protectedPaths ?? []).length && G.isMigrationPath(s)) return true;
  // A folder entry ("plugin/") that covers a protected folder or file inside it.
  if (s.endsWith('/')) return [...G.CORE_PROTECTED, ...(protectedPaths ?? [])].some((b) => norm(b).toLowerCase().startsWith(s.toLowerCase()));
  return false;
}

/** The protected list the guard reads (G.isProtected): undefined is the default list, null none. One copy (lib/grantDecision.js uses it). */
function protectedList(protectedPaths) {
  return protectedPaths === undefined ? require('./queueConfig.js').STANDARD.protectedPaths : (protectedPaths ?? []);
}

/** The folder of a normalised path, lower case with its trailing "/" ('' at the root). */
function dirOf(s) {
  const p = String(s ?? '');
  return p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1).toLowerCase() : '';
}

/**
 * Is a path inside the code folder `code` protected by more than the code folder itself (RV-OF1, review B1)? The
 * merge guard's own matcher (mergeGuard.js inList) runs over the floor and the configured list without the folder
 * entries that cover the whole code folder (the code folder entry, or a folder above it such as "plugin/"): what is
 * left is a bare protected name in any folder (CLAUDE.md, queue.config.json, lefthook.yml, package.json, .npmrc), a
 * glob (vitest.config.*), a protected subfolder or file inside the code folder, or `**\/.claude/`. A migration at any
 * depth counts too (the merge guard stops on it). Any of those makes the path the owner's, new or not.
 */
function protectedBeyondCodeFolder(s, code, protectedPaths) {
  const list = protectedList(protectedPaths);
  const rest = [...G.CORE_PROTECTED, ...list].filter((e) => {
    const n = norm(e).toLowerCase();
    return !(n.endsWith('/') && !/[*?]/.test(n) && code.startsWith(n));
  });
  if (G.inList(s, rest)) return true;
  return (protectedPaths ?? []).length > 0 && G.isMigrationPath(s);
}

/**
 * Must the owner add this path (never a track's own add)? A protected path that is not an ordinary source file in
 * CODE_FOLDERS: hooks, settings, agents, skills, CI, the queue config, manifests and lockfiles, check configs and
 * migrations; inside CODE_FOLDERS a file any other protected rule matches (protectedBeyondCodeFolder: a nested
 * CLAUDE.md, queue.config.json, package.json, a check config, a migration; RV-OF1), a FILE that exists at the base
 * (existsAtBase) and a guard file; an empty entry; and every folder entry,
 * protected or not: a folder hides what it covers (a bare protected name in any folder, `.claude/` below it, a
 * migration at any depth), and an owned folder passes the merge guard before any protected check (H1).
 * existsAtBase: (p) => does the path exist on the base branch? Default: yes (fail closed).
 */
function mustConfirm(p, protectedPaths, { existsAtBase = () => true } = {}) {
  const s = norm(p);
  if (!s || s.endsWith('/')) return true;
  if (!isProtected(s, protectedPaths)) return false;
  const low = s.toLowerCase();
  const code = CODE_FOLDERS.find((f) => low.startsWith(f));
  if (!code) return true;
  if (protectedBeyondCodeFolder(s, code, protectedPaths)) return true;
  if (existsAtBase(s)) return true;
  if (GUARD_FOLDER.test(low)) return true;
  if (GUARD_NAME.test(low.split('/').pop())) return true;
  return false;
}

/**
 * existsAtBase from the base branch's file list (`git ls-tree -r --name-only refs/heads/<base> -- <folder>`): compared
 * without case, so a path that differs from a base file only in case counts as existing (on Windows it IS that file;
 * fix round 2, M1). `null` or anything not text (the git call failed, or the branch is missing) means every file
 * exists: fail closed (L1). An empty list means the folder has no files at the base.
 * @param {string|null|undefined} listText
 * @returns {(p: string) => boolean}
 */
function baseLookup(listText) {
  if (typeof listText !== 'string') return () => true;
  const names = new Set(
    listText
      .split(/\r?\n/)
      .map((x) => norm(x).toLowerCase())
      .filter(Boolean),
  );
  return (p) => names.has(norm(p).toLowerCase());
}

/** OWNER-YES-RUN-1: the flag every ready owner command ends with; the owner's chat line goes in it after a yes. */
const OWNER_SAID = '--owner-said "<the owner\'s line, word for word>"';

/** The ready command that adds `files` to task `id`, run by the orchestrator after the owner's yes in chat. */
function ownerAddCommand(id, files, { cli = 'ravenseat' } = {}) {
  return `${cli} edit ${id} --add-files ${files.join(',')} --by owner ${OWNER_SAID}`;
}

/**
 * OWNER-YES-RUN-1 (owner 18.12): the one ready question for a file grant that needs the owner: which task, which files
 * and why. The owner answers in chat and never types a command; ownerAddCommand is what runs after a yes.
 */
function ownerAddQuestion(id, files) {
  const why = 'They are protected or a folder, so the task cannot add them itself, and the merge stops on them until it owns them.';
  return `Ask the owner in chat: "May ${id} own ${files.join(', ')}? ${why} Recommend: yes, because the task needs them." After a yes, run the command`;
}

/**
 * OWNER-YES-RUN-1: the one ready question, on one line, for a merge the owner may let past a stop (another task's files,
 * a hotspot), with the override that runs after a yes. The question names the flag: a short yes passes no other override
 * (approval/assent.js yesCovers). `why`: a full sentence; `advice`: the recommendation.
 */
function ownerMergeAsk(id, files, { why, advice, cli = 'ravenseat' }) {
  return (
    `Ask the owner in chat: "May ${id} merge with --allow-guard and its change to ${files.join(', ')}? ${why} Recommend: ${advice}." ` +
    `After a yes, run the command: ${cli} merge ${id} --allow-guard ${OWNER_SAID}`
  );
}

/**
 * OWNER-YES-RUN-1: what `merge` says to do when a guard stop (exit 4) is an intended change. merge-track's own question
 * names the files: when the printed excerpt holds it, this points at it, and when the excerpt cut it, it is printed here.
 * With no question in the output: the general one. Its --allow-guard gets past every guard stop, a protected path too.
 * No code checks what the diff holds: its advice is the asker's own reading, which afterMerge.mjs orders right before it.
 */
function guardStopAsk(id, { out, excerpt = [], cli = 'ravenseat' }) {
  const asked = /Ask the owner in chat: .*/.exec(out ?? '')?.[0].trim();
  if (asked) return excerpt.some((l) => l.includes(asked)) ? 'ask the owner the question above.' : asked;
  return ownerMergeAsk(id, ['the paths above'], { why: 'The merge guard stopped on them.', advice: 'yes, because I read the diff and it holds only what the task needs', cli });
}

/**
 * The plan for `edit <id> --add-files`: which files are added, which the task already owns, and which are refused.
 * @param {object} task the task (owned_files, shared_patch, status)
 * @param {string[]} files normalised entries (splitFiles)
 * @param {{ tasks?: object[], protectedPaths?: string[], isHotspot?: (p: string) => boolean, owner?: boolean, existsAtBase?: (p: string) => boolean, autoGrant?: ((p: string) => string|null)|null }} o
 *   owner: the owner's add (--by owner outside a track): a guard or config file and a folder are added too.
 *   existsAtBase: does the file exist on the base branch (mustConfirm); default yes, so a caller without it fails closed.
 *   autoGrant: merge.autoAgreed (lib/autoAgreed.js grantFor): the reason a path mustConfirm refuses is granted anyway,
 *   or null. Asked only after the path, hotspot and ownership checks; a granted path is in `add` and in `granted`.
 * @returns {{ error: string|null, add: string[], already: string[], granted: { path: string, reason: string }[], refused: { path: string, reason: string, owner: boolean }[] }}
 */
function addFilesPlan(task, files, { tasks = [], protectedPaths = [], isHotspot = () => false, owner = false, existsAtBase = () => true, autoGrant = null } = {}) {
  const out = { error: null, add: [], already: [], granted: [], refused: [] };
  if (!task) return { ...out, error: 'unknown task' };
  if (['done', 'cancelled'].includes(task.status)) return { ...out, error: `${task.id} is ${task.status}: nothing to add files to` };
  if (!files.length) return { ...out, error: '--add-files needs a,b (repo-relative files, or folders ending in "/")' };
  const mine = [...(task.owned_files ?? [])];
  // CLAIM-SSOT-1: a released task (parked, an idle merged partial) holds nothing; grantDecision reads the others' claims
  // (effectiveClaims), so a shrunk review task refuses only the files its branch changes.
  const { releasedNow } = require('./logic/conflicts.js');
  const others = (tasks ?? []).filter((x) => x && x.id !== task.id && G.ACTIVE_OWNER_STATUSES.includes(x.status) && !releasedNow(x));
  for (const p of files) {
    const bad = pathError(p);
    if (bad) {
      out.refused.push({ path: p, reason: bad, owner: false });
      continue;
    }
    if (covered(p, mine)) {
      out.already.push(p);
      continue;
    }
    // GRANT-FILTER-1: the refusals (a hotspot, another active task's file) come from the one decision
    // (lib/grantDecision.js grantDecision), the same for the owner and the track.
    const d = require('./grantDecision.js').grantDecision({ ...task, owned_files: mine }, p, { tasks: others, protectedPaths, isHotspot });
    if (d.decision === 'refuse') {
      out.refused.push({ path: p, reason: d.reason, owner: false });
      continue;
    }
    // AUD-B3-2 (A11): a track never adds an env, key or credentials file, protected or not; the owner's own add is not
    // stopped (owner 17.12: no owner step, no dialog). Only a protected one keeps the ready owner command it had before
    // (owner: true). ADDFILES-SECRET-NARROW-1: the real secret files only (TRACK_SECRET_FILE), not grantDecision's wider
    // name rule, which also matched source and test files such as secret.test.ts or credentials.ts.
    if (!owner && TRACK_SECRET_FILE.test(p)) {
      const reason = 'a secrets, env or key file: a track never owns one';
      out.refused.push({ path: p, reason, owner: mustConfirm(p, protectedPaths, { existsAtBase }) });
      continue;
    }
    if (!owner && mustConfirm(p, protectedPaths, { existsAtBase })) {
      const why = typeof autoGrant === 'function' ? autoGrant(p) : null;
      if (why) {
        out.granted.push({ path: p, reason: why });
        out.add.push(p);
        mine.push(p);
        continue;
      }
      const reason = p.endsWith('/')
        ? "a folder: a track adds files only, a folder needs the owner's yes"
        : "a guard or config file, or an existing file in a protected folder: it needs the owner's yes";
      out.refused.push({ path: p, reason, owner: true });
      continue;
    }
    // GRANT-FOLLOW-1: another task's changelog fragment is the owner's to add; the matching test of an owned source
    // file and the task's own fragment are added as before, but as an automatic grant with its reason (logged).
    if (!owner && d.decision === 'ask' && d.rule === 'other-changelog') {
      out.refused.push({ path: p, reason: d.reason, owner: true });
      continue;
    }
    const follow = !owner && typeof autoGrant === 'function' ? autoGrant(p) : null;
    if (follow && require('./grantDecision.js').FOLLOW_ON_REASON.test(follow)) out.granted.push({ path: p, reason: follow });
    out.add.push(p);
    mine.push(p);
  }
  // OWNER-YES-RUN-1: one question for all the owner's files, on the last of them (cli/taskEdit.mjs prints the reasons,
  // then the command).
  const forOwner = out.refused.filter((r) => r.owner);
  if (forOwner.length) forOwner[forOwner.length - 1].reason += `. ${ownerAddQuestion(task.id, forOwner.map((r) => r.path))}`;
  return out;
}

/** The remark text for an add (FILES_ADDED_PREFIX), with who added. */
function addedRemark(files, { by = 'track' } = {}) {
  return `${FILES_ADDED_PREFIX} ${files.join(', ')} (by ${by})`;
}

/**
 * Did the owner make the add? Only the exact names the writers use: "owner" (cli/taskEdit.mjs, for the OWNER_BY set
 * only) and "owner (answer to <question>)" (an owner answer's action, cli/owner.mjs). "owner bot" or "owner-ish" is not
 * the owner (GRANT-FILTER-1 review L3).
 */
function isOwnerBy(by) {
  const s = String(by ?? '').trim();
  return s === 'owner' || /^owner \(answer to [^()]*\)$/.test(s);
}

/**
 * What stands after `prefix` in a remark that is that record, else null. The writers put the record first, right after its
 * time. The same words later in a remark are quoted text (a bonus, a reason, what a plugin wrote), never a record.
 */
function recordOf(remark, prefix) {
  const s = String(remark ?? '').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, '');
  return s.startsWith(prefix) ? s.slice(prefix.length) : null;
}

/**
 * The files added during the track, read back from the task's remarks (in order, no duplicates).
 * notByOwner (GRANT-FILTER-1 review L1, round 2): leave out the adds the owner made ("(by owner)"), so an owner
 * grant never reads as an automatic one.
 */
function addedDuringTrack(task, { notByOwner = false } = {}) {
  const out = [];
  for (const r of task?.remarks ?? []) {
    const tail = recordOf(r, FILES_ADDED_PREFIX)?.trimEnd();
    if (tail === undefined) continue;
    // "(by <who>)" at the end; <who> may hold parentheses of its own ("owner (answer to Q-X-FILES)", lib/questionActions.js
    // via cli/owner.mjs), so the last " (by " decides, never the first ")" (GRANT-FILTER-1 review L1).
    const cut = tail.endsWith(')') ? tail.lastIndexOf(' (by ') : -1;
    const by = cut >= 0 ? tail.slice(cut + 5, -1) : '';
    if (notByOwner && isOwnerBy(by)) continue;
    const rest = cut >= 0 ? tail.slice(0, cut) : tail;
    for (const p of splitFiles(rest)) if (!out.includes(p)) out.push(p);
  }
  return out;
}

/** GRANT-FILTER-1: the remark prefix that records an automatic grant (lib/grantDecision.js), with its reasons. */
const GRANTED_PREFIX = 'files auto-granted';

/**
 * The remark for automatic grants: `files auto-granted (<when>, by auto-grant): a.js [reason]; b.js [reason]`. The
 * reason is in brackets (a reason can hold parentheses and commas); a "]" or ";" in it is replaced.
 * @param {{ path: string, reason: string }[]} granted
 */
function grantedRemark(granted, { when = 'during the track', by = 'auto-grant' } = {}) {
  const items = (granted ?? []).map((g) => `${norm(g.path)} [${String(g.reason ?? '').replace(/[\];[]/g, ',')}]`);
  return `${GRANTED_PREFIX} (${when}, by ${by}): ${items.join('; ')}`;
}

/** The automatic grants read back from the task's remarks (grantedRemark), in order, one per path. */
function grantedOf(task) {
  const out = [];
  for (const r of task?.remarks ?? []) {
    const s = recordOf(r, GRANTED_PREFIX);
    const colon = s === null ? -1 : s.indexOf('):');
    if (colon < 0) continue;
    for (const m of s.slice(colon + 2).matchAll(/([^\s;[\]]+) \[([^\]]*)\]/g)) {
      const p = norm(m[1]);
      if (p && !out.some((x) => x.path === p)) out.push({ path: p, reason: m[2] });
    }
  }
  return out;
}

/**
 * GRANT-FILTER-1 (receive): every automatic grant with its reason, so the owner sees and can undo it: the ones in the
 * remarks (grantedRemark, at add or during the track), and the protected files added during the track that the
 * decision grants (autoGrant), for an add logged before the remark carried the reason.
 * @returns {{ path: string, reason: string }[]}
 */
function autoGranted(task, { protectedPaths = [], autoGrant = null } = {}) {
  const out = grantedOf(task);
  if (typeof autoGrant !== 'function') return out;
  for (const p of addedDuringTrack(task, { notByOwner: true })) {
    if (out.some((x) => x.path.toLowerCase() === p.toLowerCase()) || !isProtected(p, protectedPaths)) continue;
    const why = autoGrant(p);
    if (why) out.push({ path: p, reason: why });
  }
  return out;
}

/**
 * The changed protected paths the task does not own (owned_files or shared_patch) and no other active task owns:
 * the ones the merge guard stops on and the owner can add with one command. A file another task owns is receive's
 * OWNERSHIP line, never part of this list.
 */
function missingProtected(task, changed, { tasks = [], protectedPaths = [], autoGrant = null } = {}) {
  if (!task) return [];
  const mine = [...(task.owned_files ?? []), ...(task.shared_patch ?? [])];
  // CLAIM-SSOT-1: another task holds its claim now (lib/logic/conflicts.js effectiveClaims, the same as fill), not its
  // raw owned_files: a released or shrunk task's file is this task's to add.
  const C = require('./logic/conflicts.js');
  const others = (tasks ?? [])
    .filter((x) => x && x.id !== task.id && G.ACTIVE_OWNER_STATUSES.includes(x.status))
    .map((x) => C.effectiveClaims(x));
  const out = [];
  for (const raw of changed ?? []) {
    const p = norm(raw);
    if (!p || out.includes(p) || !isProtected(p, protectedPaths) || covered(p, mine)) continue;
    if (others.some((held) => held.some((e) => overlap(e, p)))) continue;
    // merge.autoAgreed (autoGrant): a path the track may add itself is not the owner's to add.
    if (typeof autoGrant === 'function' && autoGrant(p)) continue;
    out.push(p);
  }
  return out;
}

/**
 * Receive's lines (OF-1 #2 and #3): the files added during the track, and one ready owner command for the protected
 * paths the branch changes without owning them. [] when there is nothing to say.
 */
function receiveLines(task, changed, { tasks = [], protectedPaths = [], cli = 'ravenseat', autoGrant = null } = {}) {
  if (!task) return [];
  const out = [];
  const added = addedDuringTrack(task);
  if (added.length) out.push(`OWNED FILES: ${task.id} added ${added.length} file(s) during the track: ${added.join(', ')}. The review reads them as part of the task.`);
  // GRANT-FILTER-1: every automatic grant with its reason, so the owner can see and undo it.
  const granted = autoGranted(task, { protectedPaths, autoGrant });
  if (granted.length)
    out.push(
      `AUTO-GRANTED: ${task.id} got ${granted.length} file(s) without the owner (by auto-grant, lib/grantDecision.js): ` +
        `${granted.map((g) => `${g.path} (${g.reason})`).join(', ')}. Read them in the diff; to take one back: ${cli} edit ${task.id} --files <the list without it>.`,
    );
  // merge.autoAgreed (autoGrant): the protected paths the task may add itself get a plain command, never a question.
  if (typeof autoGrant === 'function') {
    const own = missingProtected(task, changed, { tasks, protectedPaths }).filter((p) => autoGrant(p));
    if (own.length)
      out.push(
        `AUTO-GRANT: ${task.id} changes ${own.length} protected path(s) it may add without the owner (merge.autoAgreed, ` +
          `lib/grantDecision.js: ${own.map((p) => `${p} (${autoGrant(p)})`).join(', ')}): ${cli} edit ${task.id} --add-files ${own.join(',')}`,
      );
  }
  const missing = missingProtected(task, changed, { tasks, protectedPaths, autoGrant });
  if (missing.length)
    out.push(
      `OWNER: ${task.id} changes ${missing.length} protected path(s) it does not own; the merge stops on them. ` +
        `Read the diff first. ${ownerAddQuestion(task.id, missing)}: ${ownerAddCommand(task.id, missing, { cli })}`,
    );
  if (missing.length) out.push(`OWNER QUESTION (one answer applies it): ${require('./questionActions.js').filesQuestionCommand(task.id, missing, { cli })}`);
  return out;
}

/**
 * The add WARNING for a task with no owned_files (OF-1 #1), or null: a task with files, a U task (an investigation
 * without code) and a task without an id say nothing. `named`: repo paths the title or mission names (lib/startChecks.js
 * missionPaths); the protected ones become a ready --files suggestion.
 */
function noOwnedFilesWarning(task, { protectedPaths = [], named = [], cli = 'ravenseat' } = {}) {
  if (!task?.id || (task.owned_files ?? []).length || require('./taskFields.js').deliveryOf(task) === 'report') return null;
  const prot = [];
  for (const p of named ?? []) {
    const s = norm(p);
    if (s && !prot.includes(s) && isProtected(s, protectedPaths)) prot.push(s);
  }
  return (
    `WARNING: ${task.id}: class ${task.class ?? 'K'} with no owned_files. After the start a track adds each file by itself (${cli} edit ${task.id} --add-files a,b, no folders); ` +
    'guard and config files, existing files in protected folders and files other tasks own stay the owner\'s, and the merge stops on every protected path the branch changes that the task does not own. ' +
    `List the expected files or folders now ("folder/" allowed): ${cli} edit ${task.id} --files ${prot.length ? prot.join(',') : '<files>'}` +
    (prot.length ? ` (the protected paths the mission names; add the rest).` : '.')
  );
}

/**
 * Is this the track's own form of `ravenseat edit` (the push guard lets a queue track run only it): exactly the task id
 * first (the CLI reads it there), then `--add-files <list>`, plain path characters only, no `..`, no --by, no folder.
 * Anything else is no.
 */
function trackAddFilesArgs(args) {
  const list = (args ?? []).map(String);
  if (list.length !== 3 || list[1] !== '--add-files') return false;
  const [id, , value] = list;
  if (!/^[A-Za-z0-9._-]+$/.test(id) || id.startsWith('-')) return false;
  if (!/^[A-Za-z0-9._/,@+-]+$/.test(value) || value.startsWith('-')) return false;
  const files = splitFiles(value);
  // RV-OF1: the canonical list (a value of only "./" is empty, "src/a/." is a folder).
  if (!files.length || files.some((p) => p.endsWith('/'))) return false;
  return files.every((p) => !pathError(p));
}

/**
 * The task ids a track branch may add files to (RV-OF1): the id in the branch name (`<prefix><id>`, as before) and
 * every task whose `branch` field is this branch (a batch or adopted branch that carries several tasks). Not a track
 * branch: none. `tasks` is the queue's task list; a task that is done or cancelled is left out.
 * @param {string|null|undefined} branch
 * @param {object[]|null|undefined} tasks
 * @param {string|null|undefined} branchPrefix
 * @returns {string[]}
 */
function ownTaskIds(branch, tasks, branchPrefix) {
  const b = String(branch ?? '');
  const pre = String(branchPrefix ?? '');
  if (!pre || !b.startsWith(pre) || b === pre) return [];
  const ids = [b.slice(pre.length)];
  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t.id !== 'string' || t.branch !== b || ['done', 'cancelled'].includes(t.status)) continue;
    if (!ids.includes(t.id)) ids.push(t.id);
  }
  return ids;
}

module.exports = {
  FILES_ADDED_PREFIX,
  GRANTED_PREFIX,
  CODE_FOLDERS,
  norm,
  overlap,
  covered,
  protectedList,
  dirOf,
  isOwnerBy,
  grantedRemark,
  grantedOf,
  autoGranted,
  splitFiles,
  pathError,
  isProtected,
  mustConfirm,
  baseLookup,
  OWNER_SAID,
  ownerAddQuestion,
  ownerMergeAsk,
  guardStopAsk,
  ownerAddCommand,
  addFilesPlan,
  addedRemark,
  addedDuringTrack,
  missingProtected,
  receiveLines,
  noOwnedFilesWarning,
  trackAddFilesArgs,
  ownTaskIds,
};
