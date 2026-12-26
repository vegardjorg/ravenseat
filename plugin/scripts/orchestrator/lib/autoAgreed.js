// =============================================================
// autoAgreed.js: merge.autoAgreed, agreed work goes on without an owner yes; only push needs the owner (AUTO-MERGE-1).
//
// Why: owner 11.12, "auto merge agreed work, only push is sacred". A PARTIAL delivery stopped the merge until the
// owner's --allow-partial, a track's own test file or a file its mission names (an existing file in the protected code
// folder) needed `--add-files --by owner`, and a track could register a small technical choice as an owner question.
// Each became an owner question that held a slot. With merge.autoAgreed on (the default):
//   1. partialMode: a PARTIAL delivery of an agreed task (any task past the proposal: the owner added it, approved it,
//      or the orchestrator added it approved) merges its finished part as "partial-auto" (a time log row, not an
//      override); the task stays in review for the rest, the same as --allow-partial (PARTIAL-SPLIT-1: with
//      merge.partialSplit on, lib/partialSplit.js closes it and splits the rest into <id>-REST). merge.partialStop then holds only
//      a task that is not agreed or that waits on the owner's answer (an open track or owner question). Off: today's
//      stop until --allow-partial.
//   2. grantReason: `edit <id> --add-files` and receive grant a protected file the add would refuse when
//      lib/grantDecision.js grants it (GRANT-FILTER-1: plausible for the task and not on the short hard list). Logged
//      as "files-auto-granted" and listed at receive (AUTO-GRANTED). A folder and the files where a wrong change does
//      real harm (settings files, CI, secrets and env, migrations, the queue config, package files, tool setup) stay the
//      owner's. GRANT-AUTO-3 and GRANT-ASK-LESS-1: the rest of the hard list (guards, the push guard, hooks, lib/approval,
//      the grant rules, data files in the code folder, test, lint and type configs, red team tests) is a review-grant,
//      which reviewer-security checks at receive. GRANT-FOLLOW-1: a free (non-protected) path the decision grants as a
//      follow-on, the test matching an owned source file or the task's own changelog.d/<id>.md, gets its reason here
//      too ("follow-on-test: ...", "own-changelog: ..."), so `edit --add-files` logs it as "files-auto-granted".
//   3. questionRefusal: a track's question in the category "technical" (small technical choices, the agent's own
//      judgment in ask-catalog/categories.json) is refused with "decide it and record it under Assumptions"; one that
//      carries an owner action (--action, the file grant the owner applies; cli/owner.mjs cmdQuestion) is not. Genuine
//      choices (product, architecture, security, legal, database, dependency, delete, ui, followups) stay questions.
// Push is never affected: nothing here reads or changes a push rule. Night runs (cli/runOnce.mjs, lib/supervisor.js)
// still skip a PARTIAL delivery: an unattended tick never merges unfinished work.
// Pure, but for what a grant decision reads (grantDecision.js repoReader). Tested in tests/orchestrator/lib/__tests__/autoAgreed.test.ts.
// =============================================================
'use strict';

/** The time log event of a PARTIAL delivery merged by merge.autoAgreed (not an override: the setting decided it). */
const PARTIAL_AUTO_EVENT = 'partial-auto';
/** The time log event of a file granted by merge.autoAgreed. */
const FILES_GRANTED_EVENT = 'files-auto-granted';
/** The question category a track decides itself while merge.autoAgreed is on. */
const TRACK_DECIDES = Object.freeze(['technical']);

/** Is merge.autoAgreed on (default true; only an explicit false turns it off)? */
function on(config) {
  return config?.merge?.autoAgreed !== false;
}

/** Is the task agreed work: past the proposal (the owner added or approved it), and not cancelled? */
function agreed(task) {
  return !!task && typeof task === 'object' && !['proposed', 'cancelled'].includes(task.status);
}

/** The open block codes that mean the task waits on the owner's answer (lib/logic/base.js openBlockOf, BLOCK_CODES). */
const WAITS_ON_OWNER = Object.freeze(['track-question', 'owner-question']);

/** Does the task wait on the owner: an open block (no `to`) with a WAITS_ON_OWNER code? */
function waitsOnOwner(task) {
  const blocks = Array.isArray(task?.blocks) ? task.blocks : [];
  return blocks.some((b) => b && !b.to && WAITS_ON_OWNER.includes(b.code));
}

/**
 * How merge treats a PARTIAL delivery: 'flag' (--allow-partial, the owner's override), 'off' (merge.partialStop false,
 * a weakened guard), 'auto' (merge.autoAgreed on, the task agreed and not waiting on the owner's answer) or 'stop'
 * (today's stop). A PARTIAL delivery with an open question waits for the answer: the answer can change what the
 * finished part is, so partial-auto never merges past it.
 * @param {object} config the queue config
 * @param {object} task the task
 * @param {{ flag?: boolean }} o flag: --allow-partial was given
 */
function partialMode(config, task, { flag = false } = {}) {
  if (flag) return 'flag';
  if (config?.merge?.partialStop === false) return 'off';
  if (on(config) && agreed(task) && !waitsOnOwner(task)) return 'auto';
  return 'stop';
}

/** The merge output line of a partial merge in `mode` (not 'stop'). */
function partialLine(id, mode) {
  if (mode === 'auto')
    return (
      `PARTIAL-AUTO: merging the finished part of ${id} (merge.autoAgreed on, agreed work; logged as "${PARTIAL_AUTO_EVENT}"). ` +
      `With merge.partialSplit on (the default) the rest becomes its own task after the merge; off, ${id} stays in review for the rest.`
    );
  const why = mode === 'flag' ? '--allow-partial' : 'merge.partialStop off';
  return `WARNING: ${why}: merging ${id}, which the track itself called unfinished; logged as "partial-overridden".`;
}

/** What the remark on the task says about how it was merged while PARTIAL. */
function partialHow(mode) {
  if (mode === 'auto') return 'as partial-auto (merge.autoAgreed)';
  if (mode === 'off') return 'with merge.partialStop off';
  return 'with --allow-partial';
}

/** A test file: in a test folder, a snapshot folder, or named *.test.* / *.spec.*. */
const TEST_FILE = /(^|\/)(__tests__|__snapshots__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
/** Red team tests check the guards themselves: changing one stays the owner's. */
const RED_TEAM = /(^|\/)redteam\//i;

/** Is the path a test file of the track (not a red team test)? */
function isTrackTest(p) {
  const s = String(p ?? '').toLowerCase();
  return TEST_FILE.test(s) && !RED_TEAM.test(s);
}

/**
 * PLUGIN-INBOX-1: the line an answer from the owner's chat gets in a mission: "OWNER_ANSWER <question> (<date>, chat): <text>".
 * It is the owner's answer for the track, but it never opens a protected file by itself, so missionText leaves the line out.
 * Always one line, so the mark holds for the whole answer, also where only the mission's text is left (a pack, a rest task).
 */
function chatAnswer(id, time, text) {
  return `OWNER_ANSWER ${id} (${String(time ?? '?').slice(0, 10)}, chat): ${String(text ?? '').replace(/\s+/g, ' ').trim()}`;
}
/** Is this line one of chatAnswer's? Up to two words may be before it: "- <time>: " in a pack, "- " in a rest task. */
const isChatAnswer = (line) => /^\s*(?:\S+\s+){0,2}OWNER_ANSWER \S+ \([^()]*, chat\): /.test(line);

/**
 * The text that says what the task is for: title, mission and the bonus lines. Without the answers from a chat (chatAnswer),
 * since the grant rules read here which files the mission names; `chat` true has them too (a ban in one still counts).
 */
function missionText(task, { chat = false } = {}) {
  const bonus = Array.isArray(task?.bonus) ? task.bonus.map((b) => String((typeof b === 'string' ? b : b?.text) ?? '')) : [];
  const mission = String(task?.mission ?? '');
  if (chat) return [task?.title ?? '', mission, ...bonus].join('\n');
  return [task?.title ?? '', ...mission.split('\n').filter((l) => !isChatAnswer(l)), ...bonus.filter((b) => !isChatAnswer(b))].join('\n');
}

/**
 * The file names the mission text names: tokens with a file extension, without quotes, brackets, a `:line` or
 * `:a-b` suffix or the punctuation that ends a sentence, lower case and with "/" separators. `o` as in missionText.
 */
function namedFiles(task, o) {
  const out = new Set();
  for (const raw of missionText(task, o).split(/[\s,;()[\]{}<>]+/)) {
    let s = String(raw)
      .replace(/\\/g, '/')
      .replace(/^[`'"]+/, '')
      .replace(/[`'".!?]+$/, '');
    s = s.replace(/(:\d+(-\d+)?)+$/, '').replace(/[`'".:!?]+$/, '');
    s = s.replace(/^\.\//, '');
    if (!s || s.length > 200 || s.includes('..') || /^[a-z]+:/i.test(s)) continue;
    if (!/^[\w.\-/]+$/.test(s) || !/\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(s)) continue;
    out.add(s.toLowerCase());
  }
  return out;
}

/**
 * Does the mission name the path? Only a name with at least one folder counts, matched as the whole path or its end
 * at a "/" (AUTO-MERGE-1 review M1): a bare file name ("push.js", "index.js") would match files the mission never meant.
 */
function missionNames(task, p) {
  const s = String(p ?? '').toLowerCase();
  if (!s) return false;
  for (const n of namedFiles(task)) if (n.includes('/') && (s === n || s.endsWith(`/${n}`))) return true;
  return false;
}


/**
 * Why merge.autoAgreed grants a protected file the add refuses, or null. GRANT-FILTER-1: the decision is
 * lib/grantDecision.js grantDecision (owner 13.12, "let almost everything that looks reasonable through"): a file the
 * mission names, a test file, a doc, a usage or help text, the CHANGELOG, a file next to an owned file, or any
 * non-guard file under plugin/ or scripts/, and as a review-grant (GRANT-AUTO-3) a guard, a hook or another file that
 * reviewer-security checks; never a folder or a file that still asks (grantDecision.js stillAsked), unless the owner
 * approved the task and its mission names that file.
 * @param {object} task the task (title, mission, bonus, owned_files, approved_by, added_by)
 * @param {string} p a normalised entry (ownedFilesAdd.splitFiles)
 * @param {{ config?: object, protectedPaths?: string[], diff?: string, readText?: Function }} o diff (GRANT-TIER-1,
 *   receive): the branch's diff, so the `text-edit` rule of grantDecision decides an instruction or doc file; without it,
 *   as before. readText (OWNED-FILES-AUTO-2): the file reader; default the text the task delivers (grantDecision.js
 *   repoReader).
 */
function grantReason(task, p, { config, protectedPaths = [], diff, isHotspot, readMission, readText } = {}) {
  if (!on(config) || !agreed(task)) return null;
  const GD = require('./grantDecision.js');
  // Why the path is granted, whether or not the task owns it already (receive asks for the files added during the
  // track, which are owned by then).
  const key = String(p ?? '').toLowerCase();
  const owned = (task?.owned_files ?? []).filter((e) => String(e ?? '').toLowerCase() !== key);
  // GRANT-TIER-1 (receive): the hotspot test and the mission text reader go on to the decision when the caller has them.
  const extra = {
    ...(typeof diff === 'string' ? { diff } : {}),
    ...(typeof isHotspot === 'function' ? { isHotspot } : {}),
    ...(typeof readMission === 'function' ? { readMission } : {}),
    ...(typeof readText === 'function' ? { readText } : {}),
  };
  const d = GD.grantDecision({ ...task, owned_files: owned }, p, { config, protectedPaths, ...extra });
  return GD.isAutoGrant(d) ? d.reason : null;
}

/** The function addFilesPlan and receiveLines take as `autoGrant`: (p) => reason or null. One file reader for all paths. */
function grantFor(task, { config, protectedPaths = [], diff, isHotspot, readMission, readText } = {}) {
  const read = readText ?? require('./grantDecision.js').repoReader(task);
  return (p) => grantReason(task, p, { config, protectedPaths, diff, isHotspot, readMission, readText: read });
}

/**
 * Why a question is refused while merge.autoAgreed is on, or null: a track's question in a category the track decides
 * itself (TRACK_DECIDES). The owner and the orchestrator ask what they like.
 * @param {object} config
 * @param {{ track?: string|null, category?: string|null }} o
 */
function questionRefusal(config, { track = null, category = null } = {}) {
  if (!on(config) || !track || !TRACK_DECIDES.includes(String(category ?? ''))) return null;
  return (
    `a small technical choice (category ${category}) is the track's to decide while merge.autoAgreed is on: decide it, ` +
    'record it under Assumptions in track-result.md, and go on. Owner questions are for genuine choices: product ' +
    'direction, architecture, security, legal, the database, a new dependency, deleting, user-facing defaults (ui) and ' +
    'scope outside the mission'
  );
}

/** Doctor's row (cli/doctor.mjs): what the setting does now. INFO only, never WARN: both values are a choice. */
function doctorRow(config) {
  if (on(config))
    return {
      status: 'INFO',
      name: 'auto-agreed',
      message:
        'merge.autoAgreed on: a PARTIAL delivery of agreed work merges its finished part as partial-auto (logged; the ' +
        'task stays in review), files plausible for the task are granted (lib/grantDecision.js; logged, listed at receive), and small ' +
        'technical choices are the track\'s; merge.partialStop holds only tasks that are not agreed. Push still needs the owner',
      fix: 'to turn it off: ravenseat settings set merge.autoAgreed off',
    };
  return {
    status: 'INFO',
    name: 'auto-agreed',
    message:
      'merge.autoAgreed off: a PARTIAL delivery waits for --allow-partial (merge.partialStop), and existing files in the ' +
      'protected code folder need --add-files --by owner',
    fix: 'to turn it on: ravenseat settings set merge.autoAgreed on',
  };
}

module.exports = {
  PARTIAL_AUTO_EVENT,
  FILES_GRANTED_EVENT,
  TRACK_DECIDES,
  on,
  agreed,
  WAITS_ON_OWNER,
  waitsOnOwner,
  partialMode,
  partialLine,
  partialHow,
  isTrackTest,
  chatAnswer,
  isChatAnswer,
  missionText,
  namedFiles,
  missionNames,
  grantReason,
  grantFor,
  questionRefusal,
  doctorRow,
};
