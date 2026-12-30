// =============================================================
// doneCheck.js: the done command (task field `done_when`) and the fix-round cap (`max_fix_rounds`, config().maxFixRounds).
//
// Why: a track's own RESULT line says "DONE", but nothing checked that against something the owner chose. `done_when`
// is a shell command (e.g. "npm test -- src/x.test.ts") that must exit 0 in the track's worktree for the track to count
// as done. `ravenseat receive` runs it before the review package is made (no reviewer is spent on a red track), and `ravenseat merge`
// runs it again when the branch tip changed since the last green run. A red run gets the same treatment as a red gate:
// a blocker `gate-red` and a fix round (`ravenseat resume <id> --reason fix`) with the command's last output lines in the brief.
//
// The cap: every fix round counts (`resumed` entries with reason fix, written by `ravenseat resume`). At max_fix_rounds (the
// task's own field, else config().maxFixRounds, default 3) `resume --reason fix` stops retrying and asks the owner instead,
// with the queue's existing mechanism: a registered owner question (`queue.question`), the id in the task's `waiting_on`
// (so the answer reaches the next brief through answerBlock) and an open blocker `owner-question`. Each round beyond the
// cap needs its own resolved question (`<id>.fixcap<N>`), so the owner is asked again if the next round also fails.
// ERR-ROUTE-1: a caller that asks fixCap to route (lib/errorRoute.js) lets code, CI and unknown causes go on past the cap
// with one note line, up to errorRoute.hardCap (default 8); only architecture and security-design causes ask before it.
// ERR-ROUTE-UNKNOWN-1: a security-design cause asks the design question itself, with the finding in it (designQuestion),
// not whether to run another round; the answer has the cap question's id. It covers only the findings the question named:
// an architecture or security-design finding that came later gets one question of its own (`<id>.fixcap<N>.2`, then .3)
// before the round starts. One question is open at a time, and its text stays as it is.
// FIXCAP-ONCE-1: the owner's own answer (--by owner) covers those findings in later rounds too, while key, class and text
// are the same and the rounds are below errorRoute.hardCap; only a ready-made choice or a short plain yes lasts (answerLasts).
// "Take it over" or "Cancel the task" in the newest answered round stops the round.
// GRANT-AUTO-3: an owner file grant or design answer about an open finding allows one round without that question.
//
// Secrets: the command's output can hold anything the project prints (tokens in an error, env dumps). Only the TAIL is
// kept (40 lines, fixed since SETTINGS-CUT-B, each cut to LINE_MAX characters); the full output is never written
// to disk or to queue.json, and the tail itself goes only to a file in the scratchpad and into the fix brief.
//
// The finish line is fixed before the start: `acceptance` (an optional list of short criteria, `ravenseat add --accept` or
// `ravenseat edit --accept`) and `done_when` are locked once the task has started (status running or later, or a `started`
// time). The ownership fields the merge guard trusts (owned_files, shared_patch, owner_db, migr_block) follow the same
// lock (LOCKED_FIELDS). After that only the owner changes them (`--by owner`, or the board, `theBoard`); anyone else gets "<field> is
// locked after start". From inside a track worktree (the cwd is on a `<branchPrefix><id>` branch) they are refused
// whatever --by says, since a track can type `--by owner` too. The mission copies the criteria under ACCEPTANCE_TITLE,
// and the gap reviewer answers MET / NOT MET / UNCLEAR per criterion (gapCriteriaBlock). So the track being checked
// never moves its own finish line: "implementation complete" (the track) and "verified complete" (the reviewer) differ.
//
// Pure except runDoneWhen (it runs the command; `spawn` can be swapped in tests). Tested in lib/__tests__/doneCheck.test.ts
// and __tests__/queueAdopt.test.ts (receive and resume against a temporary queue), the lock and the criteria through
// queue.mjs in __tests__/queueDoneLock.test.ts.
// =============================================================
'use strict';

/** The longest done command accepted (one command line, not a script). */
const DONE_WHEN_MAX = 500;
/** The highest max_fix_rounds a task may set (a higher number is a typo, not a plan). */
const MAX_FIX_ROUNDS_LIMIT = 20;
/** The defaults for config().doneCheck and config().maxFixRounds. */
const DEFAULT_TIMEOUT_SEC = 600;
const DEFAULT_TAIL_LINES = 40;
const DEFAULT_MAX_FIX_ROUNDS = 3;
/** Each kept output line is cut to this many characters (a minified bundle on one line must not fill the brief). */
const LINE_MAX = 400;
/** At most this many acceptance criteria per task, each at most ACCEPTANCE_TEXT_MAX characters (short, checkable). */
const ACCEPTANCE_MAX = 10;
const ACCEPTANCE_TEXT_MAX = 300;
/**
 * The fields that are locked after the start, and the `by` values that mean the owner (as in lib/ownerWait.js).
 * The finish line (done_when, acceptance) and the ownership the merge guard checks against (owned_files, shared_patch,
 * owner_db, migr_block; merge-track.mjs and lib/mergeGuard.js): a track that could widen its own ownership could make
 * the merge guard let a change to .claude/ or a hook through (review H2).
 */
// risk_first (lib/riskFirst.js, DR-2): the track's own stop condition, so it must not soften it after the start.
const LOCKED_FIELDS = Object.freeze(['done_when', 'acceptance', 'owned_files', 'shared_patch', 'owner_db', 'migr_block', 'risk_first', 'merge_waiting_on']);
const OWNER_BY = new Set(['owner', 'theBoard']);
/** The statuses before the start; every other status (or a `started` time) locks the fields. */
const BEFORE_START = new Set(['proposed', 'waiting']);
/** The heading of the criteria in the mission. */
const ACCEPTANCE_TITLE = 'Acceptance criteria (fixed, do not change)';

/**
 * The shape errors for `done_when` and `max_fix_rounds` (queueLogic.validate, so add and edit both check them).
 * null or a missing field is fine (no done command, the config cap).
 * @returns {string[]} errors (empty = valid)
 */
function doneWhenErrors(o) {
  const error = [];
  const d = o?.done_when;
  if (d != null) {
    if (typeof d !== 'string' || !d.trim()) error.push('done_when must be a non-empty shell command (text)');
    else if (d.length > DONE_WHEN_MAX) error.push(`done_when can be at most ${DONE_WHEN_MAX} characters`);
    // One line: a newline would hide a second command in what the owner reads as one.
    else if (/[\u0000-\u001f\u007f]/.test(d)) error.push('done_when must be one line without control characters');
  }
  const m = o?.max_fix_rounds;
  if (m != null && !(Number.isInteger(m) && m >= 0 && m <= MAX_FIX_ROUNDS_LIMIT))
    error.push(`max_fix_rounds must be a whole number 0 to ${MAX_FIX_ROUNDS_LIMIT} (0 = no automatic fix round)`);
  error.push(...acceptanceErrors(o));
  // The riskiest assumption (lib/riskFirst.js): checked here so add and edit both validate it.
  error.push(...require('./riskFirst.js').riskFirstErrors(o));
  // The answer to the shape-first question (lib/planGate.js, PG-2): skipped or smallest.
  error.push(...require('./planGate.js').shapedErrors(o));
  return error;
}

/**
 * DW-1: the quiet forms. Each exits non-zero without a word, so a red run gives the fix brief (the command's last
 * lines) no reason. Read on one part of the command (after &&, ; and the last pipe), a leading `!` dropped.
 */
const SILENT_FORMS = [
  /^(?:test|\[\[?)(?:\s|$)/,
  /^[ef]?grep\s(?:.*\s)?(?:-[A-Za-z]*q[A-Za-z]*|--quiet|--silent)(?:\s|$)/,
  /^cmp\s(?:.*\s)?(?:-[A-Za-z]*s[A-Za-z]*|--silent|--quiet)(?:\s|$)/,
  /^diff\s(?:.*\s)?(?:-[A-Za-z]*q[A-Za-z]*|--brief)(?:\s|$)/,
  /^git\s(?:.*\s)?diff\s(?:.*\s)?--quiet(?:\s|$)/,
];
/**
 * A last pipe stage that passes text on: its exit code (0) is the pipe's, so the check before it decides nothing. A list
 * of the usual ones, so a program that is not here gets no warning: xargs is left out on purpose (it fails when the
 * command it runs fails), and awk and grep -v are judged in passesOn.
 */
const PASS_THROUGH = /^(?:tee|cat|head|tail|sort|uniq|wc|more|less|sed|tr|cut|nl|tac|column)(?:\s|$)/;
const INVERTED_GREP = /^[ef]?grep\s(?:.*\s)?(?:-[A-Za-z]*v[A-Za-z]*|--invert-match)(?:\s|$)/;
/** A first pipe stage that only gives text: a grep -v after it is the check itself, not a filter on a check's output. */
const GIVES_TEXT = /^(?:cat|git|ls|find|echo|printf|head|tail)(?:\s|$)/;

/** `set -o pipefail`, `set -euo pipefail`, `bash -o pipefail`: a failing check before the last pipe stage fails the pipe. */
const PIPEFAIL = /\s-[A-Za-z]*o\s+pipefail\b/;
/** `set -e`, `set -euo pipefail`: every command before the last one decides too. */
const ERREXIT = /\bset\s+-[A-Za-z]*e/;

/** A command before the last pipe that checks nothing itself: it sets the shell up, or prints a file. */
const SETS_UP = /^(?:set|cd|cat|head|tail)(?:\s|$)/;

/** Does `part` only print files the text before it names (`cat log` after `npm test | tee log`)? Another file is a check. */
function readsBack(part, before) {
  if (!/^(?:cat|head|tail)\s/.test(part)) return false;
  // `./log`, `"log"` and `< log` are log; `2>&1` is no file.
  const words = (s) => s.replace(/\d?>&\d/g, '').split(/[\s<]+/).map((w) => w.replace(/["']/g, '').replace(/^(?:\.\/+)+/, '')).filter(Boolean);
  const files = words(part).slice(1).filter((w) => !/^[-+]|^\d+$/.test(w));
  const named = words(before);
  return files.length > 0 && files.every((f) => named.includes(f));
}

/** Does the last pipe stage only pass text on? `first` is the commands that feed the pipe, null when there is no pipe. */
function passesOn(word, first) {
  if (PASS_THROUGH.test(word)) return true;
  if (/^[gmn]?awk\s/.test(word)) return !/\bexit\b/.test(word);
  return first != null && INVERTED_GREP.test(word) && !SILENT_FORMS.some((re) => re.test(word)) && !first.every((c) => GIVES_TEXT.test(c));
}

/** The text after the last `&&` that is outside quotes and groups (`(a && b) | c` is one part). */
function lastAndPart(s) {
  let quote = null;
  let depth = 0;
  let at = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) quote = c === quote ? null : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '{') depth += 1;
    else if (c === ')' || c === '}') {
      // A group opened before this text (cut at a `;`): what came before the close was inside it.
      if (depth) depth -= 1;
      else at = 0;
    } else if (!depth && s.startsWith('&&', i)) at = i + 2;
  }
  return s.slice(at).trim();
}

/**
 * The command word of one part, the way the shell reads it: grouping `(`, `{` and `!` dropped, env assignments
 * (`X=1`) dropped, a path before the program and its `.exe` cut (`/usr/bin/grep` = grep), and `sh -c "<inner>"` / `bash -c`
 * unwrapped.
 * null when the part cannot be read here (command substitution, backticks, eval, an odd number of quotes): the caller
 * then warns (fail closed; the warning is advice, never a stop).
 */
function readPart(raw) {
  let s = String(raw).trim();
  if (/\$\(|`|(?:^|\s)eval\s/.test(s) || (s.match(/"/g) ?? []).length % 2 || (s.match(/'/g) ?? []).length % 2) return null;
  for (let prev = null; prev !== s; ) {
    prev = s;
    s = s.replace(/^[({!]\s*/, '').replace(/\s*[)}]$/, '').replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/, '').trim();
  }
  s = s.replace(/^(?:[^\s"']*[\\/])([^\s\\/]+)/, '$1').replace(/^([^\s"'.]+)\.exe(?=\s|$)/i, '$1');
  // One quoted text to the end of the part: `sh -c "a" && sh -c "b"` is two commands, not one inner text.
  const inner = /^(?:sh|bash|dash|zsh)\s+-c\s+(["'])((?:\\.|(?!\1)[^\\])*)\1\s*$/.exec(s);
  return inner ? { inner: inner[2] } : { word: s };
}

/** The parts of a command whose failure is quiet, or that cannot be read; nested `sh -c` is read once more. */
function quietParts(cmd, depth = 0) {
  const out = [];
  for (const seg of cmd.split(/&&|;/)) {
    const stage = seg.split(/\|&?/).pop().trim();
    if (!stage) continue;
    const r = readPart(stage);
    if (!r) out.push({ part: stage, unreadable: true });
    else if (r.inner != null) out.push(...(depth < 2 ? quietParts(r.inner, depth + 1) : [{ part: stage, unreadable: true }]));
    else if (SILENT_FORMS.some((re) => re.test(r.word))) out.push({ part: stage.replace(/^!\s*/, ''), unreadable: false });
  }
  return out;
}

/**
 * The part that decides the exit code: the last `;` part, its last `||` alternative, its last pipe stage. When that is
 * a no-op (`npm test || true`, `npm test; true`, `X || exit 0`) or passes text on (`npm test | tee log`), the command is
 * green whatever the code does. Each is given as readPart reads it (the same reading as the quiet forms), with `sh -c`
 * opened, or as written when it cannot be read or starts with `!` (a negated no-op fails). The pipe is the one in the
 * last `&&` part; `first` is the commands of its first stage (more than one in a group), null when there is no pipe.
 * `stage` is null after an `&&` without a pipe: the parts before it decide too. `before` is the text before that `&&`
 * ('' without one), `part` the text after it, `feeds` the commands of every stage but the last.
 */
function exitDecider(cmd, depth = 0) {
  const inner = (part) => (depth < 2 && !/^[({\s]*!/.test(part) ? readPart(part)?.inner : null);
  const word = (part) => (/^[({\s]*!/.test(part) ? part : readPart(part)?.word ?? part);
  const whole = inner(cmd);
  if (whole != null) return exitDecider(whole, depth + 1);
  // `{ a; b; }` ends with a part that only closes the group.
  const last = cmd.split(';').map((x) => x.trim()).filter((x) => x && !/^[)}\s]+$/.test(x)).pop() ?? '';
  const alt = last.split('||').pop().trim();
  const part = lastAndPart(alt);
  const stages = part.split(/(?<!\|)\|(?!\|)&?/).map((x) => x.trim());
  const before = alt.slice(0, alt.length - part.length).replace(/&&\s*$/, '').trim();
  const words = (s) => s.split('&&').map((c) => word(c.trim()));
  if (stages.length === 1 && part !== alt) return { alt: word(alt), stage: null, first: null, before, part: word(part) };
  const stage = stages[stages.length - 1];
  const nested = inner(stage);
  if (nested != null) return exitDecider(nested, depth + 1);
  return { alt: word(alt), stage: word(stage), first: stages.length > 1 ? words(stages[0]) : null, before, feeds: stages.slice(0, -1).flatMap(words) };
}

/**
 * DW-1 (closes the gap lib/controls.js names: a done command that passed makes a task VERIFIED even when it checks
 * nothing): one WARNING line for `ravenseat add` and `edit`, never an error. A no-op (lib/kickstart.js noOpCommands:
 * true, echo, exit 0, or a package script whose body is one; `packageJson` is the text, or `root` the folder it is read
 * from) is green whatever the code does. A quiet form (SILENT_FORMS) fails without saying why; a command with `||` is
 * taken to print its own reason. null when neither, or when done_when is empty.
 * @returns {string|null}
 */
function doneWhenWarning(id, command, { packageJson = null, root = null } = {}) {
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd) return null;
  let pkg = packageJson;
  if (pkg == null && root) {
    try {
      pkg = require('node:fs').readFileSync(require('node:path').join(root, 'package.json'), 'utf8');
    } catch {
      // error-ignored: without package.json a package script is not judged (no guess)
      pkg = null;
    }
  }
  const noOp = (c) => require('./kickstart.js').noOpCommands([c], pkg).length > 0;
  const nothing = `WARNING ${id}: done command checks nothing (${cmd}): it is green whatever the code does. Use a command that fails when the work is missing, e.g. the targeted test of the change.`;
  if (noOp(cmd)) return nothing;
  // L1 (fix round 1): the exit code comes from the last part; a no-op or a pass-through there masks the check.
  let d = exitDecider(cmd);
  // A no-op after the last `&&`, or a command that only reads back what the part before it wrote, decides nothing: what is
  // before it does (`npm test | tee log && echo ok`, `npm test | tee log && cat log`).
  while (!d.stage && d.before && (noOp(d.part) || readsBack(d.part, d.before))) d = exitDecider(d.before);
  // With pipefail the earlier stages decide too, so the last one masks nothing, unless they only give text or do nothing
  // (`set -o pipefail; npm test; cat log | tail -5`) and no set -e or `&&` lets an earlier command decide.
  const decides = (parts) => parts.some((c) => c.trim() && !SETS_UP.test(c.trim()) && !noOp(c.trim()));
  const kept = d.first && PIPEFAIL.test(cmd) && (decides(d.before.split('&&')) ||
    (ERREXIT.test(cmd) && decides(cmd.split(/&&|;/).slice(0, -1))) || !d.feeds.every((c) => GIVES_TEXT.test(c) || noOp(c)));
  const masks = d.stage && !kept && (noOp(d.stage) || passesOn(d.stage, d.first));
  if ((d.alt && noOp(d.alt)) || masks) return nothing;
  // A command with `||` is taken to print its own reason (the no-op alternative is caught above).
  if (cmd.includes('||')) return null;
  const q = quietParts(cmd)[0];
  if (q?.unreadable)
    return `WARNING ${id}: done command could not be read here (${q.part}): check that a red run prints why it failed, or use a test that names the failure.`;
  if (q)
    return `WARNING ${id}: done command fails without saying why (${q.part}): a red run gives the fix round no reason. Make it print why, e.g. ${q.part} || (echo "<what is missing>" && exit 1), or use a test that names the failure.`;
  return null;
}

/** The shape errors for `acceptance`: null or missing is fine, otherwise a list of 1 to ACCEPTANCE_MAX one-line texts. */
function acceptanceErrors(o) {
  const v = o?.acceptance;
  if (v == null) return [];
  if (!Array.isArray(v) || !v.length || v.length > ACCEPTANCE_MAX)
    return [`acceptance must be a list of 1 to ${ACCEPTANCE_MAX} short criteria (null removes it)`];
  for (const c of v) {
    if (typeof c !== 'string' || !c.trim()) return ['acceptance: every criterion must be a non-empty text'];
    if (c.length > ACCEPTANCE_TEXT_MAX)
      return [`acceptance: a criterion can be at most ${ACCEPTANCE_TEXT_MAX} characters`];
    // One line each, as done_when: the mission and the gap prompt number them one per line.
    if (/[\u0000-\u001f\u007f]/.test(c)) return ['acceptance: a criterion must be one line without control characters'];
  }
  return [];
}

/** The criteria as a clean list (trimmed, empty ones dropped); [] without any. */
function acceptanceList(o) {
  return (Array.isArray(o?.acceptance) ? o.acceptance : [])
    .filter((c) => typeof c === 'string' && c.trim())
    .map((c) => c.trim());
}

/** The statuses where an agent may not have picked the task up yet: before the start, or marked running by fill. */
const MAYBE_UNPICKED = new Set([...BEFORE_START, 'running']);

/**
 * Has the task started (the lock applies)? IN-10c #6: the lock starts with the agent, read from the attempt records
 * (lib/logic/attempt.js; an attempt gets `started` from the agent's start row in the time log). A task `fill` marked
 * running, or released with `set <id> waiting`, whose attempts never started (reserved, superseded, expired) is still
 * editable, so a task no agent picked up can get its owned files fixed instead of being cancelled. Status review or later
 * means the agent ran, and a task with no attempt record at all (pick, cloud, a queue from before attempts) keeps the
 * old rule: status running, or a `started` time. Friction: none (it removes a lock that held nothing back, no stop, no
 * tokens), so no setting; the safe side holds whenever the record is missing. The caller passes the attempts after the
 * time log rows (cli/taskEdit.mjs), so an agent that started a moment ago is seen. The prompt file fill wrote may still
 * name the old files: `fill --ids <id>` writes it again.
 */
const lockStarted = (o) => {
  if (BEFORE_START.has(o?.status) && !o?.started) return false;
  if (!MAYBE_UNPICKED.has(o?.status)) return true;
  const attempts = Array.isArray(o?.attempts) ? o.attempts : [];
  if (!attempts.length) return true;
  return attempts.some((x) => !!x?.started || x?.state === 'running');
};

/**
 * The lock on the finish line: the error text when `changes` (the new values per field an edit writes) touches a
 * locked field this caller may not change, otherwise null. An unchanged value is not a change. `inTrack` (the track
 * branch the cwd is on) refuses whatever `by` says; after the start only the owner (OWNER_BY) may change them.
 * @param {object} o the task as it is now
 * @param {Record<string, unknown>} changes
 * @param {{ by?: string|null, inTrack?: string|null }} [who]
 * @returns {string|null}
 */
function doneLockError(o, changes, { by = null, inTrack = null } = {}) {
  const touched = LOCKED_FIELDS.filter(
    (f) => Object.hasOwn(changes ?? {}, f) && JSON.stringify(changes[f] ?? null) !== JSON.stringify(o?.[f] ?? null),
  );
  if (!touched.length) return null;
  const names = touched.join(' and ');
  if (inTrack)
    return `${names} cannot be changed from inside a track worktree (branch ${inTrack}); ask the owner (ravenseat question)`;
  if (!lockStarted(o) || OWNER_BY.has(String(by ?? '').trim())) return null;
  return `${names} ${touched.length > 1 ? 'are' : 'is'} locked after start; ask the owner (ravenseat question). On the owner's word: the same command with --by owner ${require('./ownedFilesAdd.js').OWNER_SAID}, or the board`;
}

/** The criteria in the track block (the mission); null without criteria. */
function acceptanceBlock(o) {
  const list = acceptanceList(o);
  if (!list.length) return null;
  return [
    `**${ACCEPTANCE_TITLE}:**`,
    ...list.map((c, i) => `${i + 1}. ${c}`),
    'The owner set these before the start, and `ravenseat edit` refuses to change them from your worktree. Each one is',
    'MET, NOT MET or UNCLEAR on the delivery: say in track-result.md how each is met (file:line or test). One that is',
    'wrong or impossible: say so in the report (or SendMessage); never work around it.',
  ].join('\n');
}

/**
 * FOLD-2b: the criteria of the host's folded parts (lib/logic/foldParts.js partsOf; a part done with its host is
 * left out), one entry per part that has acceptance or a done command: { part, origin, list, doneWhen }. [] without a
 * queue or without parts, so every other task's gap prompt is unchanged.
 */
function partCriteria(o, queue) {
  if (!o?.id || !Array.isArray(queue?.tasks)) return [];
  return require('./logic/foldParts.js')
    .partsOf(queue, o.id)
    .filter((p) => p.status !== 'done' && typeof p.fold?.part === 'string')
    .map((p) => ({
      part: p.fold.part,
      origin: p.id,
      list: acceptanceList(p),
      doneWhen: typeof p.done_when === 'string' ? p.done_when.trim() : '',
    }))
    .filter((x) => x.list.length || x.doneWhen);
}

/**
 * The part of the reviewer-gap prompt for a task with criteria or a done command; null without either. The criteria
 * are A1..An and the done command is D; each gets one line after the FINDINGS line, and NOT MET is a finding.
 * FOLD-2b: with `queue`, each folded part's own criteria follow as P<part>.1..n (and P<part>.D for its done command),
 * so `P` + part id `H.2` gives PH.2.1; a part's NOT MET is a finding tagged with the part id. A part the track reports
 * `PART <part> NOT DONE` is unfolded by receive into a task of its own and does not merge, so its lines are not findings.
 */
function gapCriteriaBlock(o, queue = null) {
  const list = acceptanceList(o);
  const d = typeof o?.done_when === 'string' ? o.done_when.trim() : '';
  const parts = partCriteria(o, queue);
  if (!list.length && !d && !parts.length) return null;
  const partLines = parts.flatMap((p) => [
    `- Folded part ${p.part} (origin ${p.origin}), its own acceptance:`,
    ...p.list.map((c, i) => `- P${p.part}.${i + 1}: ${c}`),
    ...(p.doneWhen ? [`- P${p.part}.D: the part's done command \`${p.doneWhen}\` (judge whether the delivery meets it).`] : []),
  ]);
  // REVIEW-TEXT-1: the answer template names only the IDs listed here, so a task without done_when gets no D line.
  const ids = [
    ...list.map((_, i) => `A${i + 1}`),
    ...(d ? ['D'] : []),
    ...parts.flatMap((p) => [...p.list.map((_, i) => `P${p.part}.${i + 1}`), ...(p.doneWhen ? [`P${p.part}.D`] : [])]),
  ];
  return [
    'Fixed acceptance criteria (set by the owner before the start; the track could not change them):',
    ...list.map((c, i) => `- A${i + 1}: ${c}`),
    ...(d
      ? [
          `- D: the done command \`${d}\` (the orchestrator ran it green before this review, so its evidence is that run,`,
          '  not the command text; judge whether it really exercises what the mission asks, not only that it passes).',
        ]
      : []),
    ...partLines,
    `After the FINDINGS line, answer each listed ID (${ids.join(', ')}) on its own line: \`<ID> MET|NOT MET|UNCLEAR <evidence>\`,`,
    'where the evidence is a file:line or command output you read. Answer no ID that is not listed.',
    'Every NOT MET is a HIGH finding and counts in H=; a criterion met only in part is NOT MET. UNCLEAR is not a',
    'finding by itself; say what would settle it.',
    ...(parts.length
      ? [
          'The folded parts are answered the same way (`P<part>.<n>|P<part>.D MET|NOT MET|UNCLEAR <evidence>`); a part\'s',
          'NOT MET is a HIGH finding tagged with its part id (`[part H.2]` in the finding text). The track\'s `PART <part> DONE`',
          'line is its own word, not evidence. A part the report marks `PART <part> NOT DONE` is unfolded at receive into a',
          'task of its own and does not merge: answer its lines `NOT MET unfolded`, which is not a finding.',
        ]
      : []),
  ].join('\n');
}

/** A positive integer from the config, or the default. */
const positiveInt = (v, standard) => (Number.isInteger(v) && v > 0 ? v : standard);

/** The time budget and the tail length from config().doneCheck, with the defaults. */
function doneCheckSetup(cfg = {}) {
  const k = cfg?.doneCheck ?? {};
  return {
    timeoutSec: positiveInt(k.timeoutSec, DEFAULT_TIMEOUT_SEC),
    tailLines: DEFAULT_TAIL_LINES, // SETTINGS-CUT-B: doneCheck.tailLines retired
  };
}

/**
 * The last `n` lines of the text (trailing empty lines dropped), each cut to LINE_MAX characters. Redacted FIRST
 * (lib/storeText.js, the shared route for agent text that is stored: the tail goes to a file and into the fix brief),
 * then cut, so a cut never keeps the prefix of a secret; a redaction that fails gives one withheld line, never raw text.
 */
function tailOf(text, n = DEFAULT_TAIL_LINES) {
  const lines = require('./storeText.js')
    .storeText(text)
    .replace(/\r\n?/g, '\n')
    .replace(/\s+$/, '')
    .split('\n');
  const kept = lines.length === 1 && lines[0] === '' ? [] : lines.slice(-n);
  return kept.map((l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)} …` : l));
}

/**
 * Runs the done command in `cwd` (the track's worktree) through the shell, with a time budget. Only the tail of the
 * output is returned (see Secrets in the header); stdout comes first, then stderr, since spawnSync cannot interleave them.
 * At the budget the whole tree is ended, the shell and everything it started (lib/treeRun.js): spawnSync's own timeout
 * killed only the shell, and on Windows a hanging command it started lived on with a dead parent.
 * `spawn` is a spawnSync, called as spawn(file, args, options) (lib/gateEnv.js trackCodeSpawn gives one).
 * `processGuard` ({ cfg, folder, kind, track }, lib/processGuard.js): the run registers itself, is tagged with the track
 * and runs at a lower priority, as processGuard.* says. null (tests, callers without a data folder): none of that.
 * `argv` (an argument array) instead of `command`: runArgv below, no shell, with `input` on stdin (user hooks, HOOKS-1).
 * @returns {{ ok: boolean, exit: number|null, timedOut: boolean, durationSec: number, tail: string[] }}
 */
function runDoneWhen({ command, argv = null, input = null, env = null, cwd, timeoutSec = DEFAULT_TIMEOUT_SEC, tailLines = DEFAULT_TAIL_LINES, spawn = null, processGuard = null }) {
  if (argv) return runArgv({ argv, input, env, cwd, timeoutSec, tailLines, spawn });
  const t0 = Date.now();
  const meta = processGuard
    ? require('./processGuard.js').metaFor(processGuard.cfg ?? {}, { ...processGuard, maxMs: timeoutSec * 1000, command })
    : null;
  const s = require('./treeRun.js').runBounded(command, {
    cwd,
    timeoutMs: timeoutSec * 1000,
    // A large buffer: an overflow kills the command, which would read as a red run that is not the code's fault.
    maxBuffer: 1 << 28,
    ...(spawn ? { spawn } : {}),
    meta,
  });
  const timedOut = s.timedOut;
  // A run ended at the budget has no exit code of its own (the supervisor's is not the command's).
  const exit = !timedOut && typeof s?.status === 'number' ? s.status : null;
  const text = [s?.stdout ?? '', s?.stderr ?? '', s?.error && !timedOut ? s.error.message : '']
    .map((x) => String(x).replace(/\s+$/, ''))
    .filter(Boolean)
    .join('\n');
  const tail = tailOf(text, tailLines);
  // SU-1 item 6: the setting's command, not a code path, so a new user can raise the limit (lib/baseHealth.js swaps the key).
  if (timedOut)
    tail.push(`(stopped at the time limit (timeout) of ${timeoutSec} s; raise it with: ravenseat settings set doneCheck.timeoutSec <seconds>)`);
  return { ok: exit === 0 && !timedOut, exit, timedOut, durationSec: Math.round((Date.now() - t0) / 100) / 10, tail };
}

/** The most stdout an argv run keeps (ARGV_STDOUT_MAX); more ends the run (spawnSync's maxBuffer) as a failed one. */
const ARGV_STDOUT_MAX = 1024 * 1024;

/**
 * The argv form of runDoneWhen (HOOKS-1, owner 17.12: user hooks run with this runner, no new one): `argv` is an
 * argument array run WITHOUT a shell (execFile semantics: no quoting, no expansion), `input` goes to its stdin, `env`
 * replaces the environment when given. Hidden window (windowsHide). At the budget the program is ended with everything it
 * started (lib/treeRun.js spawnTreeSync), as in the shell form. Returns runDoneWhen's shape plus `stdout`
 * (the raw answer, at most ARGV_STDOUT_MAX; the caller reads and caps it) and the tail of stderr only.
 * @returns {{ ok: boolean, exit: number|null, timedOut: boolean, durationSec: number, tail: string[], stdout: string }}
 */
function runArgv({ argv, input, env, cwd, timeoutSec, tailLines, spawn }) {
  const t0 = Date.now();
  const run = spawn ?? require('./treeRun.js').spawnTreeSync;
  let s;
  try {
    s = run(String(argv[0]), argv.slice(1).map(String), {
      cwd,
      input: input ?? '',
      env: env ?? process.env,
      encoding: 'utf8',
      timeout: timeoutSec * 1000,
      killSignal: 'SIGKILL',
      maxBuffer: ARGV_STDOUT_MAX,
      windowsHide: true,
      shell: false,
    });
  } catch (e) {
    s = { status: null, stdout: '', stderr: '', error: e };
  }
  const timedOut = s?.error?.code === 'ETIMEDOUT';
  const exit = !timedOut && typeof s?.status === 'number' ? s.status : null;
  const text = [s?.stderr ?? '', s?.error && !timedOut ? s.error.message : '']
    .map((x) => String(x).replace(/\s+$/, ''))
    .filter(Boolean)
    .join('\n');
  const tail = tailOf(text, tailLines);
  if (timedOut) tail.push(`(stopped at the time limit (timeout) of ${timeoutSec} s)`);
  return {
    ok: exit === 0 && !timedOut && !s?.error,
    exit,
    timedOut,
    durationSec: Math.round((Date.now() - t0) / 100) / 10,
    tail,
    stdout: String(s?.stdout ?? ''),
  };
}

/** The file the orchestrator keeps the red run in (overwritten each run): markdown with the command and the tail. */
function doneCheckReport({ id, command, cwd, step, run, tip = null }) {
  const verdict = run.ok ? 'GREEN' : run.timedOut ? 'RED (time budget)' : `RED (exit ${run.exit ?? '?'})`;
  return [
    `# Done command for ${id}: ${verdict}`,
    '',
    `- Command: \`${command}\``,
    `- Where: ${cwd} (the track's worktree)${tip ? `, branch tip ${String(tip).slice(0, 12)}` : ''}`,
    `- Step: ${step}, ${run.durationSec} s`,
    '',
    `The last ${run.tail.length} line(s) of the output (only the tail is kept, never the full output):`,
    '',
    '~~~~',
    ...run.tail,
    '~~~~',
    '',
  ].join('\n');
}

/**
 * The cap for the task: its own max_fix_rounds, else config().maxFixRounds, else 3.
 * Friction: at the cap the task becomes an owner question (exit 8). maxFixRounds null (`settings set maxFixRounds none`;
 * "off" is read the same way) is no cap, Infinity: the queue never asks. The default stays 3; a task's own
 * max_fix_rounds still wins. Not a guard (it bounds cost, it protects no file), so no weakens.
 */
function maxFixRoundsFor(o, cfg = {}) {
  if (Number.isInteger(o?.max_fix_rounds) && o.max_fix_rounds >= 0) return o.max_fix_rounds;
  const c = cfg?.maxFixRounds;
  if (c === null || c === 'off') return Infinity;
  return Number.isInteger(c) && c >= 0 ? c : DEFAULT_MAX_FIX_ROUNDS;
}

/** The fix rounds the task has had: `resumed` entries with reason fix (a context continuation is not a fix round). */
function fixRoundsUsed(o) {
  return (Array.isArray(o?.resumed) ? o.resumed : []).filter((r) => r?.reason === 'fix').length;
}

/**
 * The owner question id for a fix round beyond the cap: `<id>.fixcap<used>`, kept within the 40-character id rule. `part`
 * 2 and up is a later question about the same round (`<id>.fixcap<used>.2`), for findings the earlier one did not name.
 */
function capQuestionId(id, used, part = 1) {
  const suffix = `.fixcap${used}${part > 1 ? `.${part}` : ''}`;
  return `${String(id).slice(0, 40 - suffix.length)}${suffix}`;
}

/**
 * The id of the task's `n`th cap question about this round. An id that was withdrawn (withdrawRoundQuestions) is skipped
 * for good: the next question has another text, and an owner line that names the old id must never answer it.
 */
function capQuestionAt(o, used, n = 1) {
  const gone = new Set(takenAway(o));
  let left = n;
  for (let part = 1; ; part += 1) {
    const id = capQuestionId(o?.id, used, part);
    if (!gone.has(id)) left -= 1;
    if (left <= 0) return id;
  }
}

/**
 * May the task get one more fix round? `allowed` is true below the cap, and at or above it only when the owner has
 * resolved the question for exactly this round (queue.resolved has capQuestionId).
 * ERR-ROUTE-1 (lib/errorRoute.js), opt-in with `{ route: true }` (the causes the task records) or `{ causes }`: at the
 * cap a round whose causes are all code, ci or unknown goes on with `auto` and one `note` line, below errorRoute.hardCap;
 * an architecture or security-design cause asks, also below the cap.
 * Without the option the old rule holds: every cap asks.
 * GRANT-AUTO-3: where it would ask, an owner yes given since the last delivery (ownerYesForRound: a file grant for code
 * and CI causes only, or an answer that names the finding) allows the round too; `questionId` then says what the yes was, for the line resume prints.
 * @returns {{ used: number, max: number, reached: boolean, questionId: string, allowed: boolean, byOwner: boolean,
 *   route?: string, classes?: string[], auto?: boolean, note?: string|null, reason?: string, hardCap?: number,
 *   covered?: string[], openText?: string|null }} covered: the owner-call findings an answered question named, for this
 *   round or an earlier one (capQuestion leaves them out); openText: the text of the question already open under questionId,
 *   which capQuestion keeps; `carried: true`: allowed by the owner's answers to earlier rounds only (byOwner is then false);
 *   guardFiles: per security-design finding, the protected files a guard change needs (guardFilesOf); offGuard: the names of
 *   those findings that are about no guard file (offGuardOf)
 * `fixed` (ASK-LESS-1): the open findings their own reviewer's newest report names as fixed (ownerCallYes). Without it the
 * owner is asked as before.
 */
function fixCap(o, queue, cfg = {}, { route = false, causes = null, fixed = [] } = {}) {
  const used = fixRoundsUsed(o);
  const max = maxFixRoundsFor(o, cfg);
  const questionId = capQuestionAt(o, used);
  const reached = used >= max;
  if (!route && !Array.isArray(causes)) {
    const yes = reached ? ownerYes(o, queue, cfg, questionId, used, { unknownAsks: true }) : null;
    return { used, max, reached, questionId: yes ?? questionId, allowed: !reached || !!yes, byOwner: !!yes };
  }
  const ER = require('./errorRoute.js');
  const d = ER.decide(Array.isArray(causes) ? causes : ER.causesOf(o), { used, max, cfg });
  const ask = d.route === 'owner';
  const call = d.reason === 'owner-call' ? ownerCallYes(o, queue, cfg, used, causes, fixed) : null;
  const yes = call ? call.yes : ask ? ownerYes(o, queue, cfg, questionId, used, { causes, unknownAsks: ER.setup(cfg).mode === 'ask' }) : null;
  // FIXCAP-ONCE-1: only answers from earlier rounds cover it. That is no new owner word for this round, so byOwner stays
  // false (the plateau still looks at a stalled agent), unless a question of this round is open, which resume then withdraws.
  const kept = !!call?.earlier && openQuestionText(o, queue, call.questionId, true) === null;
  const auto = (!ask && reached) || kept;
  const guardFiles = call && !yes ? guardFilesOf(o, queue, cfg) : {};
  return {
    used,
    max,
    reached,
    covered: call?.covered ?? [],
    openText: ask && !yes ? openQuestionText(o, queue, call?.questionId ?? questionId, !!call) : null,
    guardFiles,
    offGuard: call && !yes ? offGuardOf(o, cfg, guardFiles) : [],
    questionId: yes ?? call?.questionId ?? questionId,
    allowed: !ask || !!yes,
    byOwner: !!yes && !kept,
    carried: kept,
    route: d.route,
    classes: d.classes,
    reason: d.reason,
    hardCap: d.hardCap,
    auto,
    note: kept
      ? `Fix round ${used + 1} without a new owner question: the owner answered ${yes} about the findings that need the owner, and they have not changed.${
          call.fixed.length ? ` Their own reviewer names ${call.fixed.join(', ')} as fixed; the merge gate still counts what is open.` : ''}`
      : auto ? d.note : null,
  };
}

/** What the owner said yes to for this round: the cap question's own id, or what ownerYesForRound names; null for no yes. */
function ownerYes(o, queue, cfg, questionId, used, opts = {}) {
  if ((queue?.resolved ?? []).includes(questionId)) return answerAllowsRound(queue, questionId) ? questionId : null;
  return used < require('./errorRoute.js').setup(cfg).hardCap ? ownerYesForRound(o, queue, opts) : null;
}

/** The last sentence of a question about owner-call findings: the keys it asks about. The code writes it, never a reviewer. */
const ASKED_ABOUT = 'Findings in this question: ';
/** The name an answer covers a finding by: its key, or its code on an item without one. */
const findingName = (x) => String(x.key ?? x.code ?? 'no-key');
/**
 * What stands behind each name in that sentence: a hash of the finding's class and full text as they were asked (the quote
 * is cut and leaves the class out). A later round compares it (earlierAnswers).
 */
const findingStamp = (x) =>
  require('node:crypto').createHash('sha256').update(JSON.stringify([x.class ?? null, x.text ?? null])).digest('hex').slice(0, 12);
/**
 * The findings a question asked about, each `{ name, stamp }`. Read from the end of its text, which cannot change once it
 * is answered (setQuestion), so a finding whose own quoted sentence names another key covers nothing. A question from
 * before the stamps (FIXCAP-ONCE-1) gives stamp null.
 */
function askedList(q) {
  const t = String(q?.text ?? '');
  const at = t.lastIndexOf(ASKED_ABOUT);
  if (at < 0) return [];
  return t.slice(at + ASKED_ABOUT.length).replace(/\.$/, '').split(', ').map((s) => {
    const m = /^(\S+) \(([0-9a-f]{12})\)$/.exec(s);
    return m ? { name: m[1], stamp: m[2] } : { name: s, stamp: null };
  });
}
/** The finding names alone. */
const askedAbout = (q) => askedList(q).map((x) => x.name);

/**
 * The text of the task's question that is open under `questionId`, when it must stay as it is: the owner may be reading
 * it, so a finding that comes now waits for the next question instead of ending up under an answer to the old text. That
 * holds for an owner-call cause and for a question that names findings; any other cap question is refreshed as before.
 */
function openQuestionText(o, queue, questionId, ownerCall) {
  if ((queue?.resolved ?? []).includes(questionId) || !roundQuestionIds(queue, o?.id).includes(questionId)) return null;
  const q = queue.question[questionId];
  return ownerCall || askedAbout(q).length ? (q.text ?? null) : null;
}

/** The short plain yeses, as the whole line. A list of what lasts, not of what ends a yes: any other word asks again. */
const PLAIN_YES = /^(?:(?:yes|ja)[.!]?(?: (?:as recommended|som anbefalt))?|as recommended|som anbefalt)[.!]?$/i;
/** Is the whole answer a short plain yes, also "ja, som anbefalt"? What it says yes to is the caller's to check. */
const plainYes = (text) => PLAIN_YES.test(String(text ?? '').trim().split(/[\s,]+/).join(' '));

/** FIXCAP-APPLY-1: the words an answer behind question numbers starts with ("1 ja, 2 nei"). No unit: "2 runder" is no answer. */
const ANSWER_START = '(?:ja|jo|yes|ok|okay|greit|som anbefalt|as recommended|nei|no)(?![\\p{L}\\p{N}])';
/** "1 til 8 som anbefalt": a range of question numbers first in a line or a quote. Only before an answer word ("1 til 8 dager" is a time). */
const NUMBER_RANGE = new RegExp(`(^\\s*|')(\\d{1,2}) til (\\d{1,2})(?=[.:)]? ${ANSWER_START})`, 'giu');
/** The text with each such range as "1-8", the form linePicks reads and LIMITS does not take for "til 8" or "1 til". */
const rangesRead = (text) => String(text).replace(NUMBER_RANGE, (all, lead, a, b) => (Number(a) < Number(b) ? `${lead}${a}-${b}` : all));

/**
 * What one line picks: the exact text of a ready-made choice that starts a round, also by its number in the question
 * (`choices`); 'yes' for a short plain yes, also behind the numbers of the questions it answers ("1-8 som anbefalt");
 * 'no' for "Take it over" or "Cancel the task"; null for anything else. One of `ids` (lower case) may stand first.
 */
function linePicks(line, choices, ids) {
  const words = String(line ?? '').trim().split(/[\s,]+/);
  while (words.length && ids.includes(words[0].replace(/[.:)]$/, '').toLowerCase())) words.shift();
  const rest = rangesRead(words.join(' '));
  const number = /^(?:choice )?(\d{1,2})[.)]?$/i.exec(rest)?.[1];
  const label = number ? choices?.[number - 1] : rest;
  if (ROUND_CHOICES.includes(label)) return label;
  if (STUCK_CHOICES.includes(label)) return 'no';
  return PLAIN_YES.test(rest.replace(/^(?:\d{1,2}(?:[-–]\d{1,2})?[.:)]? )+/, '')) ? 'yes' : null;
}

/** The answer to question `id` in its parts, and linePicks for its question. The form: logic/questions.js choiceAnswer. */
function answerParts(o, queue, id) {
  const text = String(queue.resolutions[id].answer).trim();
  const [, main, note] = /^(.+?) \(note: (.*)\)$/s.exec(text) ?? [null, text, null];
  return { main, note, picks: (line) => linePicks(line, queue.question?.[id]?.choices, [id, o.id].map((x) => String(x).toLowerCase())) };
}

/** One part of a batch line: question numbers, an answer word, and nothing but words behind it. */
const BATCH_PART = new RegExp(`^\\d{1,2}(?:[-–]\\d{1,2})?[.:)]? ${ANSWER_START}(?: [\\p{L}\\p{N}'-]+)*$`, 'iu');
/**
 * FIXCAP-APPLY-1: what the owner's chat line, stored with the answer to question `id`, says about that question. A batch
 * line ("1 ja, 2 nei") answers several, and its numbers are mapped by the --reading alone, which must quote exactly one
 * whole part for this question ("<id>: 1 because '1 ja'"): then that part and the reading's own words for it count. In
 * every other case the whole text does: no such reading, or a line with anything beside numbered answers, since a limit
 * at its end can be about all of them.
 */
function saidAbout(said, id) {
  const { plainWords } = require('./approval/ownerSaid.js');
  const [, line, reading] = /^(.*) \[read as: (.*)\]$/s.exec(said) ?? [];
  if (!line) return said;
  const parts = line.replace(/[.!]$/, '').split(/[,;] ?| (?:og|and) |(?<=\p{L})[.!] /u).map(rangesRead);
  if (parts.length < 2 || !parts.every((p) => BATCH_PART.test(p))) return said;
  const name = String(id).replaceAll('.', '\\.');
  const own = [...reading.matchAll(new RegExp(`(?<![\\p{L}\\p{N}._-])${name}: ([^'":,;]*)because '([^']+)'`, 'giu'))];
  const named = reading.match(new RegExp(`(?<![\\p{L}\\p{N}._-])${name}(?![\\p{L}\\p{N}_-])`, 'giu')) ?? [];
  if (own.length !== 1 || named.length !== 1) return said;
  // The question numbers of each part, lowest first. A number in two parts ("1-3 ja, 2 nei") has no clear answer.
  const spans = parts.map((p) => /^(\d{1,2})(?:[-–](\d{1,2}))?/.exec(p)).map(([, a, b = a]) => [Number(a), Number(b)].sort((x, y) => x - y));
  const twice = spans.some(([a, b], i) => spans.slice(i + 1).some(([c, d]) => a <= d && c <= b));
  const hit = parts.filter((p) => plainWords(p) === plainWords(rangesRead(own[0][2])));
  return hit.length === 1 && !twice ? `${hit[0]} [read as: ${own[0][1]}]` : said;
}

/** One of these phrases as whole words, in a text in plainWords form with a space on each side. */
const anyPhrase = (list) => new RegExp(` (?:${list.join('|')}) `, 'u');
/** An answer for a time, or for this round only (English and Norwegian). Read only by endsOlder: nothing lasts by it. */
const LIMITS = anyPhrase([
  'only', 'once', 'until', 'till', 'temporar\\p{L}*', 'provisional\\p{L}*', 'interim', 'one off', 'so far', 'for (?:now|the moment|a while)', 'today(?! s )', 'tonight', 'tomorrow',
  'this (?:morning|afternoon|evening|week|month|year)', '(?:one|\\p{N}+) more', '(?:no|not any) more (?:fix )?rounds?',
  '(?:just|this|last|final|one|single|\\p{N}+)(?: more| last| final| single| fix)* (?:time|rounds?|go|pass|try|attempts?|chance)',
  '(?:an?|one|two|en|ei|et|\\p{N}+) (?:h|hrs?|hours?|mins?|minutes?|days?|weeks?|months?|t|timer?|minutt(?:er)?|dag(?:er)?|uker?|måned(?:er)?)',
  'bare', 'kun', 'inntil', '(?:enn )?så lenge', 'midlertidig\\p{L}*', 'foreløpig\\p{L}*', 'engangs\\p{L}*', '(?:for|akkurat) nå', 'i (?:dag|kveld|morgen|natt|år|første omgang)',
  '(?:denne|siste|neste|[eé]n|ei|\\p{N}+)(?: siste| ekstra)* (?:gang(?:en|er)?|runde[nr]?|uken?|uka|måneden|kvelden)', '(?:[eé]n|ett?|\\p{N}+) til', '(?:ikke|ingen) flere runder',
  'til (?:neste|jul|påske|\\p{L}+dag|\\p{N}+)',
]);
/** A refusal in own words that lib/approval/ownerCall.js has no no-word for (English and Norwegian). Only for endsOlder. */
const REFUSES = anyPhrase([
  'split\\p{L}*', 'cancel\\p{L}*', 'reject\\p{L}*', 'declin\\p{L}*', 'abort\\p{L}*', 'halt\\p{L}*', 'stopp?\\p{L}*', 'disagree\\p{L}*', 'negative', 'veto', 'discard\\p{L}*', 'scrap\\p{L}*', 'abandon\\p{L}*',
  'forbid\\p{L}*', 'giv(?:e|ing) up', 'myself', 'tak(?:e|ing) (?:it |this |that )?over', '(?:leave|give|hand) (?:it|this|that) to me', 'i (?:ll|will) (?:do|take|handle|fix) (?:it|this|that)',
  'overta(?:r|tt)?', 'tar? (?:den |det |dette )?over', 'selv', 'jeg (?:gjør|tar|fikser|ordner) (?:det|den|dette|denne)', 'gi(?:r)? opp', 'avbr[yu]t\\p{L}*', 'la(?:r)? (?:det |den )?være', 'uenig', 'negativt?',
  'avvis\\p{L}*', 'kanseller\\p{L}*', 'dropp\\p{L}*', 'forkast\\p{L}*', 'uaktuelt', 'del(?: (?:den|det|oppgaven))? opp',
  // The words that take an earlier answer back.
  't(?:ake|akes|aking|aken|ook) (?:\\p{L}+ ){0,4}back', 'revert\\p{L}*', 'withdr[ae]w\\p{L}*', 'retract\\p{L}*', 'revok\\p{L}*', 'undo', 'chang(?:e|ed|ing) my mind',
  'angr(?:er|e|et)', 'trekk(?:er|e)?', 'trukket', 'ta(?:r|tt)? (?:\\p{L}+ ){0,4}tilbake', 'ombestem\\p{L}*', 'tilbakekall\\p{L}*',
]);

/**
 * FIXCAP-ONCE-1: does the answer to question `id`, which does not last itself, also end the older answers? Only a refusal
 * or a limit does (REFUSES, LIMITS, a no word of ownerCall.js); other own words say nothing about the older answers. A note
 * behind a choice that starts a round tells the agent what to do, so there only a limit counts ("don't touch the tests" is
 * no refusal). The owner's chat line (owner_said) counts too, the part about this question (saidAbout). Known limit: a
 * refusal or limit in a word none of the lists has leaves the older answers about other findings as they are; its own
 * findings are asked about again all the same.
 */
function endsOlder(o, queue, id) {
  if (!answerAllowsRound(queue, id)) return true;
  if (typeof queue.resolutions?.[id]?.answer !== 'string') return false;
  const { plainWords } = require('./approval/ownerSaid.js');
  const { readyReading } = require('./approval/ownerCall.js');
  const { main, note, picks } = answerParts(o, queue, id);
  const line = queue.resolutions[id].owner_said ?? null;
  const said = line === null ? null : saidAbout(line, id);
  if ([main, note, said].some((x) => x !== null && picks(x) === 'no')) return true;
  // Without the ids and the choices' own words: a task can be named ONCE, and a choice says "today".
  const own = (text) => {
    let t = String(text);
    for (const c of ROUND_CHOICES) t =t.replaceAll(c, ' ');
    for (const x of [id, o.id]) t = t.replace(new RegExp(`(?<![\\p{L}\\p{N}_-])${String(x).replaceAll('.', '\\.')}(?![\\p{L}\\p{N}_-])`, 'giu'), ' ');
    return ` ${plainWords(rangesRead(t).replace(/\p{N}+/gu, ' $& '))} `;
  };
  if ([main, note, said].some((x) => x !== null && LIMITS.test(own(x)))) return true;
  // readyReading gives a word a ready yes unless it is one of its no words, and nothing for a plain yes or a number.
  const saysNo = (w) => readyReading({ name: 'resolve', args: ['Q-1', '--choice', '1'] }, { text: w })?.flag.startsWith('--reading "Q-1: yes') === false;
  return [picks(main) ? null : main, said].some((x) => x !== null && (REFUSES.test(own(x)) || own(x).trim().split(' ').some(saysNo)));
}

/**
 * FIXCAP-ONCE-1 (owner 23.12): does the answer to question `id` last for later rounds? Only a ready-made choice or a short
 * plain yes does (linePicks), and a note behind it must be one too, for the same choice. Everything else allows its own
 * round as before (answerAllowsRound) and is asked about again. The same holds for the owner's chat line stored with the
 * answer (cli/owner.mjs owner_said): it must be found in the chat, and when it came through a --reading (ownerSaid.js
 * ownerSaidSplit), the answer must be a ready-made choice and the reading must name that choice, or say yes to it.
 */
function answerLasts(o, queue, id) {
  const { owner_said: said, owner_said_unverified: unverified } = queue.resolutions[id];
  const { main, note, picks } = answerParts(o, queue, id);
  const choice = picks(main);
  const agrees = (line) => ['yes', choice].includes(picks(line));
  if (!choice || choice === 'no' || (note !== null && !agrees(note))) return false;
  if (said == null) return true;
  const [, line, reading] = /^(.*) \[read as: (.*)\]$/s.exec(said) ?? [null, said, null];
  if (unverified || !agrees(line)) return false;
  // "<ID>: <choice> because '<the owner's words>'"; the ready one says "yes to this call", and the call has the choice.
  return reading === null || (choice !== 'yes' && agrees(reading.replace(/(?: to this call)? because '[^'"]*'$/, '')));
}

/**
 * ASK-LESS-1: is the answer to question `id`, which does not last (answerLasts), the owner's verified answer with words of
 * the owner's own in it? They are read in the owner's chat line when one is stored (an agent may have written the answer),
 * else in the answer and the note behind its choice. Only such an answer may cover a finding its reviewer says is fixed. Never one whose chat line the guard did not find in the chat, one stored with a text
 * in brackets for a line nobody knows (cli/decide.mjs LINE_UNKNOWN, the damaged log and the empty flag in cli/owner.mjs
 * loggedOwnerLine), or one whose --reading says something else than the answer: those count for their own round only.
 */
function answerWorded(o, queue, id) {
  const { owner_said: said, owner_said_unverified: unverified } = queue.resolutions[id];
  if (unverified || /^\s*\[/.test(String(said ?? ''))) return false;
  const { main, note, picks } = answerParts(o, queue, id);
  const choice = picks(main);
  if (choice === 'no') return false;
  const about = said == null ? null : saidAbout(said, id);
  const [, line, reading] = /^(.*) \[read as: (.*)\]$/s.exec(about ?? '') ?? [null, about, null];
  if (reading !== null) {
    const read = picks(reading.replace(/(?: to this call)? because '[^'"]*'$/, ''));
    if (read === null || !['yes', choice].includes(read)) return false;
  }
  return (line === null ? [main, note] : [line]).some((x) => x !== null && /\p{L}/u.test(x) && picks(x) === null);
}

/**
 * FIXCAP-ONCE-1: what the owner answered in the rounds before this one, newest first. An answer that allows a round covers
 * each finding its question named, by key and stamp, in later rounds too. Only an answer recorded as the owner's (OWNER_BY,
 * as in ownerYesForRound) lasts that long; one by a hook, the orchestrator or nobody counts for its own round only. A round
 * with a refusing answer ends the walk: the older answers count no more, and when the owner picked "Take it over" or
 * "Cancel the task" in the newest round they answered, it stops this one (`refused`). An answer that does not last
 * (answerLasts) covers nothing, and no older answer covers a finding its question named; the older answers about other
 * findings stay, unless it is a refusal or a limit (endsOlder), which ends them all. The plateau question of a round (lib/fixPlateau.js), this one's too, counts as a refusal the
 * same way; a yes to it covers no finding. A question that is missing, unanswered, closed by the system, another task's (a
 * cut id can be the same) or without a stamp on every finding covers nothing, so the owner is asked.
 * @returns {{ refused: string|null, asked: Map<string, string>, worded: Map<string, string> }} asked: `<key> <stamp>` to
 *   the id of the newest question. worded (ASK-LESS-1): the same for the owner's answers that do not last only for their
 *   added words (answerWorded); ownerCallYes counts one when the finding's own reviewer now says it is fixed
 */
function earlierAnswers(o, queue, used) {
  const asked = new Map();
  const worded = new Map();
  const again = new Set();
  const resolved = new Set(queue?.resolved ?? []);
  const answered = (id) => {
    const r = queue.resolutions?.[id];
    // capQuestion starts every text with the task's id, and an answered text is frozen.
    return resolved.has(id) && !!r?.answer && r.by !== SYSTEM_BY && String(queue.question?.[id]?.text ?? '').startsWith(`${o.id} (`);
  };
  let newest = true;
  for (let round = used; round >= 0; round -= 1) {
    const ids = [];
    // This round's own cap questions are read by ownerCallYes.
    if (round < used) for (let id = capQuestionAt(o, round); answered(id); id = capQuestionAt(o, round, ids.length + 1)) ids.push(id);
    const plateau = require('./fixPlateau.js').plateauQuestionId(o?.id, round);
    if (answered(plateau)) ids.push(plateau);
    const byOwner = ids.filter((id) => OWNER_BY.has(queue.resolutions[id].by));
    const no = byOwner.find((id) => !answerAllowsRound(queue, id));
    if (no) return { refused: newest ? no : null, asked, worded };
    const own = ids.filter((id) => !answerLasts(o, queue, id));
    if (own.some((id) => endsOlder(o, queue, id))) return { refused: null, asked, worded };
    // The newest part of the round first.
    for (const id of [...ids].reverse()) {
      const list = askedList(queue.question[id]);
      const into = own.includes(id) ? worded : asked;
      if (id !== plateau && byOwner.includes(id) && list.every((x) => x.stamp) && (into === asked || answerWorded(o, queue, id)))
        for (const x of list) if (!again.has(x.name) && !into.has(`${x.name} ${x.stamp}`)) into.set(`${x.name} ${x.stamp}`, id);
      if (into === worded) for (const x of list) again.add(x.name);
    }
    if (byOwner.length) newest = false;
  }
  return { refused: null, asked, worded };
}

/**
 * FR-215: the question whose ready-made design choice also answers finding `y`, the same gap reported again (owner 26.12):
 * an earlier finding of this task with the same class and file, and the same line or its key in the text of `y`. Another
 * gap is asked about, also in that file. A short yes or own words cover their own finding only. undefined when there is none.
 */
function sameGapAnswer(o, queue, asked, y) {
  if (!y.file || !y.class) return undefined;
  const words = String(y.text ?? '').split(/[\s,;()[\]"'`]+/).map((w) => w.replace(/[.:?!]+$/, ''));
  const same = (z) => (z.line != null && z.line === y.line) || (z.key !== y.key && [z.key, String(z.key).replace(/^reviewer-/, '')].some((k) => words.includes(k)));
  const ids = (o.review_items ?? []).filter((z) => z.class === y.class && z.file === y.file && same(z)).map((z) => asked.get(`${z.key} ${findingStamp(z)}`));
  return ids.find((id) => {
    if (!id) return false;
    const { main, picks } = answerParts(o, queue, id);
    return [...DESIGN_CHOICES, ...CHANGE_CHOICES].includes(picks(main));
  });
}

/**
 * The owner's yes for a round with an architecture or security-design cause: the answered questions for this round, and
 * below errorRoute.hardCap those of earlier rounds (earlierAnswers), must together name every such open finding. The ones
 * left get one question, under the next free id. A refusing answer ("Take it over", "Cancel the task") in the newest
 * answered round stops the round. A cause that is no open finding has no name: only an answer for this round covers it.
 * ASK-LESS-1 (owner 24.12): an earlier answer with added words, which lasts for its own round only, still covers a finding
 * in `fixed`: its own reviewer's newest report names it on a FIXED line (cli/reviewItem.mjs ownFixedKeys). The owner has
 * nothing new to decide there. It closes nothing: the finding is open until the merge gate's own rules close it.
 * @returns {{ yes: string|null, questionId: string, covered: string[], earlier?: boolean, fixed?: string[] }} earlier: the
 *   yes is made of answers from earlier rounds only; fixed: the findings covered only because their reviewer says so
 */
function ownerCallYes(o, queue, cfg, used, causes, fixed = []) {
  const ER = require('./errorRoute.js');
  const saidFixed = new Set((Array.isArray(fixed) ? fixed : []).map((k) => String(k).toLowerCase()));
  const byReview = [];
  const covered = new Set();
  const said = [];
  let questionId = capQuestionAt(o, used);
  while ((queue?.resolved ?? []).includes(questionId)) {
    if (!answerAllowsRound(queue, questionId)) return { yes: null, questionId, covered: [] };
    for (const name of askedAbout(queue.question?.[questionId])) covered.add(name);
    said.push(questionId);
    questionId = capQuestionAt(o, used, said.length + 1);
  }
  // A refusal or a limit given to this round's own question ends the older answers at once, as one in an earlier round does:
  // never an answer that lasts. endsOlder first: it takes a question with no stored answer, answerLasts does not.
  const before = said.some((id) => endsOlder(o, queue, id) && !answerLasts(o, queue, id)) ? { refused: null, asked: new Map(), worded: new Map() } : earlierAnswers(o, queue, used);
  if (!said.length && before.refused) return { yes: null, questionId: before.refused, covered: [] };
  const belowHardCap = used < ER.setup(cfg).hardCap;
  const calls = ER.ownerCalls(o);
  const old = new Set();
  for (const x of belowHardCap ? calls : []) {
    // Every open finding under the key must be one that was asked about: capQuestion leaves covered findings out by key.
    const same = calls.filter((y) => y.key === x.key);
    const worded = saidFixed.has(String(x.key).toLowerCase()) ? before.worded : new Map();
    const name = (y) => `${y.key} ${findingStamp(y)}`;
    const lasting = same.map((y) => before.asked.get(name(y)) ?? sameGapAnswer(o, queue, before.asked, y));
    const ids = same.map((y, i) => lasting[i] ?? worded.get(name(y)));
    if (!x.key || covered.has(x.key) || ids.includes(undefined)) continue;
    covered.add(x.key);
    if (lasting.includes(undefined)) byReview.push(x.key);
    for (const id of ids) old.add(id);
  }
  const out = (yes, earlier = false) => ({ yes, questionId, covered: [...covered], earlier, fixed: byReview });
  const isOpen = (c) => c?.source === 'finding' && calls.some((x) => x.class === c.class && x.text === c.text);
  const nameless = (Array.isArray(causes) ? causes : ER.causesOf(o)).some((c) => ER.route(ER.classify(c)) === 'owner' && !isOpen(c));
  if ((said.length || (old.size && !nameless)) && calls.every((x) => covered.has(findingName(x))))
    return out([...old, ...said].join(', '), !said.length);
  const more = belowHardCap ? ownerYesForRound(o, queue, { causes, covered }) : null;
  return out(more ? [...old, ...said, more].join(', ') : null);
}

/**
 * GRANT-AUTO-3 (owner 22.12): one owner yes covers the fix round it is for. For a task in review with an open finding: the
 * owner granted it a file (`edit --add-files --by owner`, or an answer that did), or answered a question that names the
 * finding's key. It must be newer than the delivery and the last fix round, so each yes allows one round and the next one
 * asks again; a missing or unreadable time is no yes.
 * A file grant says nothing about a design, so it counts only when no cause goes to the owner (lib/errorRoute.js). With an
 * open architecture or security-design finding, the owner's answers must name each such finding. Pure.
 * @param {{ causes?: unknown[]|null, unknownAsks?: boolean, covered?: Set<string> }} [x] causes: the ones the caller
 *   routed (null: the ones the task records); unknownAsks: an unknown cause needs the owner too (errorRoute.mode ask and a
 *   caller without routing); covered: findings an answered round question already named (ownerCallYes)
 * @returns {string|null} the answered question ids, or FILE_GRANT_YES; null when there is no such yes
 */
function ownerYesForRound(o, queue, { causes = null, unknownAsks = false, covered = new Set() } = {}) {
  if (o?.status !== 'review') return null;
  const open = (Array.isArray(o.review_items) ? o.review_items : []).filter((x) => x?.status === 'open' && x.mark !== 'defer');
  if (!open.length) return null;
  const fixes = (Array.isArray(o.resumed) ? o.resumed : []).filter((r) => r?.reason === 'fix');
  const times = [o.review_at ?? o.delivered, ...fixes.map((r) => r.time)].map((t) => Date.parse(t ?? '')); // node-safety-ok: checked with Number.isFinite on the next line
  if (!times.every(Number.isFinite)) return null;
  const since = Math.max(...times);
  const later = (t) => {
    const ms = Date.parse(t ?? '');
    return Number.isFinite(ms) && ms > since;
  };
  const ER = require('./errorRoute.js');
  const needsCall = (cause) => {
    const cls = ER.classify(cause);
    return ER.route(cls) === 'owner' || (unknownAsks && cls === 'unknown');
  };
  const all = open.filter((x) => needsCall({ ...x, source: 'finding' }));
  const calls = all.filter((x) => !covered.has(findingName(x)));
  // A cause for the owner that is no open finding has no key an answer could name.
  const named = (c) => c?.source === 'finding' && all.some((x) => x.class === c.class && x.text === c.text);
  if ((Array.isArray(causes) ? causes : ER.causesOf(o)).some((c) => needsCall(c) && !named(c))) return null;
  const OFA = require('./ownedFilesAdd.js');
  const granted = !calls.length && (Array.isArray(o.remarks) ? o.remarks : []).some((r) => {
    const one = { remarks: [r] };
    return later(String(r).split(' ')[0]) && OFA.addedDuringTrack(one).length > 0 && !OFA.addedDuringTrack(one, { notByOwner: true }).length;
  });
  if (granted) return FILE_GRANT_YES;
  const keysOf = (x) => [x.key, String(x.key ?? '').replace(/^reviewer-/, '')].filter((k) => /#\d+:./.test(String(k ?? '')));
  const words = (q) => [q.text, q.context, q.source].flatMap((t) => String(t ?? '').split(/[\s,;()[\]"'`]+/).map((w) => w.replace(/[.:?!]+$/, '')));
  const answers = [];
  const tied = new Set([...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? []), ...(o.blocks ?? []).flatMap((b) => b?.registered ?? [])]);
  // A round question covers what its last sentence lists (askedAbout), never a key a quoted finding mentions.
  const rounds = new Set(roundQuestionIds(queue, o.id));
  for (const [qid, r] of Object.entries(queue?.resolutions ?? {})) {
    const q = queue.question?.[qid];
    if (!q || rounds.has(qid) || !(tied.has(qid) || q.track === o.id) || q.category === 'technical') continue;
    if (OWNER_BY.has(r?.by) && later(r.time) && answerAllowsRound(queue, qid)) answers.push({ qid, words: words(q) });
  }
  const answerTo = (x) => answers.find((y) => keysOf(x).some((k) => y.words.includes(k)))?.qid ?? null;
  const said = (calls.length ? calls : open).map(answerTo);
  if (calls.length && said.includes(null)) return null;
  return [...new Set(said.filter(Boolean))].join(', ') || null;
}

/** What ownerYesForRound returns for a file grant without a question: read after "allowed by the owner's answer to". */
const FILE_GRANT_YES = 'the file grant (edit --add-files --by owner)';

/** The extra sentence of a cap question routed by error category: why it comes to the owner. */
function routeWhy(cap) {
  if (cap?.reason === 'hard-cap')
    return ` The causes are ${(cap.classes ?? []).join(', ')}, but the hard ceiling for automatic rounds is reached (errorRoute.hardCap ${cap.hardCap}).`;
  if (cap?.reason === 'owner-call' && Array.isArray(cap.classes) && cap.classes.length)
    return ` A cause needs your call (${cap.classes.filter((c) => require('./errorRoute.js').route(c) === 'owner').join(', ')}).`;
  return '';
}

/** The sentence in the context of a question about owner-call findings: how long the answer holds (earlierAnswers). */
const ANSWER_LASTS =
  ' One answer covers the findings named here, in later fix rounds too, while they are unchanged and below ' +
  'errorRoute.hardCap, when it is a ready-made choice or only a short plain yes. Added words reach the agent for this ' +
  'round, and you are asked again in the next one.';

/** The choices of a security design question; the first is recommended: it changes nothing for anyone. */
const DESIGN_CHOICES = Object.freeze(['Keep the guard as it is today', 'Change the guard as the finding says']);
/** ANSWER-WIRE-FIT-1: the choices when the findings are about no guard file (offGuardOf); the first is recommended. */
const CHANGE_CHOICES = Object.freeze(['Make the change the finding asks for', 'Leave it as it is']);
/**
 * A question quotes this many findings of each class, each cut to this many characters. Its answer covers only those; the
 * rest get the next question. The fullest question, with a stamp per finding, must stay within logic/questions.js
 * QUESTION_MAX_TEXT.
 */
const DESIGN_QUOTED = 5;
const DESIGN_TEXT_MAX = 280;
/** The task title in a round question, cut so the fullest question stays within the question limit (logic/questions.js). */
const TITLE_MAX = 100;
const titleOf = (o) => {
  const t = String(o.title ?? '');
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 3)}...` : t;
};

/**
 * One finding in plain words: its key and its sentence on one line, without the routing tag. Double quotes become single:
 * the next brief prints the question beside the owner's `Answer: "..."`, which a finding must not imitate.
 */
function findingWords(x) {
  const key = findingName(x);
  const t = String(x.text ?? '')
    .replace(/["“-‟«»＂]/g, "'")
    .replace(/\[(?:architecture|security-design)\]|\broute:\s*(?:architecture|security-design)\b/gi, ' ')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .replace(/^[\s,;:.|-]+/, '')
    .trim();
  if (!t) return `Finding ${key} (no text, read it in the review).`;
  const cut = t.length > DESIGN_TEXT_MAX ? `${t.slice(0, DESIGN_TEXT_MAX - 3)}...` : t;
  return `Finding ${key}: ${cut}${/[.!?]$/.test(cut) ? '' : '.'}`;
}

/** At most this many protected files in one guard change question; the rest are asked about as before. */
const GUARD_FILES_MAX = 10;
/** What the text of a question may hold (logic/questions.js QUESTION_MAX_TEXT). */
const CARD_TEXT_MAX = 4000;
/**
 * ASK-LESS-1 (owner 24.12): the protected files a guard change needs, so the question about it can name them and the one
 * answer covers both. Per open security-design finding: the file it is on, and the paths with a folder in its text, that
 * are protected and that the task does not own. Left out are a file no answer can give (no valid path, a hotspot, another
 * active task's: resolve refuses the whole answer then) and an env, key or credentials file, which no guard change needs.
 * The files are the reviewer's words, so the owner reads each name before one is added. Pure.
 * @returns {Record<string, string[]>} finding name to files
 */
function guardFilesOf(o, queue, cfg = {}) {
  const OFA = require('./ownedFilesAdd.js');
  const GD = require('./grantDecision.js');
  const H = require('./hotspots.js');
  const list = OFA.protectedList(cfg?.protectedPaths);
  const hotspots = H.hotspotsOf(cfg ?? {});
  // Only the refusals are read here: the owner decides the rest, so nothing is looked up in git.
  const facts = { tasks: queue?.tasks ?? [], protectedPaths: list, isHotspot: (p) => H.isHotspot(p, hotspots), readText: () => null, realPath: (p) => p };
  const needs = (p) =>
    p && !p.endsWith('/') && /^[\w.@+/-]+$/.test(p) && OFA.isProtected(p, list) && !GD.isSecretFile(p) &&
    GD.grantDecision(o, p, { ...facts, config: { merge: { autoAgreed: false } } }).decision === GD.ASK;
  const out = {};
  for (const x of require('./errorRoute.js').ownerCalls(o)) {
    if (x.cls !== 'security-design') continue;
    const name = findingName(x);
    out[name] = [...new Set([...(out[name] ?? []), ...placesOf(x).filter(needs)])];
  }
  return out;
}

/** The file a finding is on, and the paths with a folder in its text, normalised and without line numbers. */
function placesOf(x) {
  const OFA = require('./ownedFilesAdd.js');
  const inText = String(x.text ?? '').split(/[\s,;()[\]{}<>`'"|]+/).filter((w) => /[^/]\/[^/]/.test(w) && /\.[A-Za-z][A-Za-z0-9]{0,7}(?:[:.!?]|$)/.test(w));
  return [x.file, ...inText].map((w) => OFA.norm(String(w ?? '').replace(/(?::\d+(?:-\d+)?)+(?=\D*$)/, '').replace(/[.:!?]+$/, '')));
}

/**
 * ANSWER-WIRE-FIT-1 (FR-255): the names of the open security-design findings that are about no guard file, so the
 * question offers the change and not "keep the guard". A guard file here is a protected one, owned by the task or not;
 * in the code folder (ownedFilesAdd.js CODE_FOLDERS) only one on the hard list, one the gate class raises on (gateClass.js
 * raiseList: merge and gate code) or one the change needs a grant for (`guardFiles`), since that whole folder is
 * protected. A finding without a file counts as one about a guard. Pure.
 * @returns {string[]}
 */
function offGuardOf(o, cfg, guardFiles) {
  const OFA = require('./ownedFilesAdd.js');
  const GC = require('./gateClass.js');
  const list = OFA.protectedList(cfg?.protectedPaths);
  const { raise } = GC.raiseList(cfg?.gates, list);
  const isGuard = (p) =>
    !!p && (require('./grantDecision.js').hardReason(p, list) !== null || GC.protectedHit([p], raise) !== null ||
      (OFA.isProtected(p, list) && !OFA.CODE_FOLDERS.some((f) => p.toLowerCase().startsWith(f))));
  const calls = require('./errorRoute.js').ownerCalls(o).filter((x) => x.cls === 'security-design');
  const onGuard = new Set(calls.filter((x) => !x.file || guardFiles[findingName(x)]?.length || placesOf(x).some(isGuard)).map(findingName));
  return [...new Set(calls.map(findingName))].filter((n) => !onGuard.has(n));
}

/**
 * ERR-ROUTE-UNKNOWN-1: the question fields for a cause that is a security design choice: the choice itself, with the
 * finding in it. An architecture finding beside it is quoted too, since the one answer covers both. Null when none of
 * `calls` (the open owner-call findings this question asks about) carries the choice (then the cap question is asked).
 * ANSWER-WIRE-FIT-1: findings about no guard file (cap.offGuard; capQuestion never mixes the two) get CHANGE_CHOICES.
 */
function designQuestion(o, cap, calls, { lastFailure = null } = {}) {
  const security = calls.filter((x) => x.cls === 'security-design');
  if (!security.length) return null;
  const architecture = calls.filter((x) => x.cls === 'architecture');
  const words = (list) => list.map(findingWords).join(' ');
  const off = security.every((x) => cap.offGuard?.includes(findingName(x)));
  const choices = off ? CHANGE_CHOICES : DESIGN_CHOICES;
  return {
    text:
      (off
        ? `${o.id} (${titleOf(o)}): the reviewer asks for a change that is your choice. ${words(security)} ` +
          'Should the agent make the change the finding asks for, or leave it as it is?'
        : `${o.id} (${titleOf(o)}): the fix would change what a guard allows or denies, and that choice is yours. ${words(security)} ` +
          'Should the guard keep the rule it has today, or change as the finding says?') +
      (architecture.length ? ` Say in your answer what to do about the architecture too (with added words you are asked again next round). ${words(architecture)}` : ''),
    recommendation: choices[0],
    choices: [...choices, ...STUCK_CHOICES.slice(1)],
    category: 'security',
    context:
      'The reviewer marked this as a security design choice, not a bug, so the queue does not decide it. ' +
      (off ? 'Making the change is recommended because the reviewer asks for it.' : 'Keeping the rule is recommended because nothing changes for anyone.') +
      ANSWER_LASTS +
      (cap.covered?.length ? ' Your earlier answer did not cover them.' : '') +
      (lastFailure ? ` The last check: ${lastFailure}.` : '') +
      (cap.used >= cap.hardCap ? ` The task has had ${cap.used} fix rounds, the hard limit for automatic rounds (errorRoute.hardCap ${cap.hardCap}).` : ''),
    if_yes: off
      ? `The agent makes the change the finding describes: ravenseat resume ${o.id} --reason fix.`
      : `The guard keeps today's rule and the agent solves the finding without changing it: ravenseat resume ${o.id} --reason fix.`,
    if_no:
      (off
        ? 'Leave it: the round starts for what else is open, and the agent leaves this as it is, with your answer in its brief. '
        : 'Change the guard: the agent makes the change the finding describes, with your answer in its brief. ') +
      'Take it over or cancel: the queue starts no round.',
  };
}

/** The choices of a stuck-task question (the fix-round cap here, the plateau in fixPlateau.js); the first is recommended. */
const STUCK_CHOICES = Object.freeze(['Another fix round', 'Take it over', 'Cancel the task']);
/** Every ready-made choice that starts a round. */
const ROUND_CHOICES = Object.freeze([...DESIGN_CHOICES, ...CHANGE_CHOICES, STUCK_CHOICES[0]]);

/**
 * Does the owner's answer to a stuck-task question allow a new round? Resolved, and not answered with "Take it over"
 * or "Cancel the task" (choiceAnswer keeps the label first). Before, being resolved was enough, so "Cancel the task"
 * still let the next fix round start (audit P0-10, 11.12). A free-text answer allows it, as before.
 */
function answerAllowsRound(queue, questionId) {
  if (!(queue?.resolved ?? []).includes(questionId)) return false;
  if (queue?.resolutions?.[questionId]?.by === SYSTEM_BY) return false; // closed with its task, never answered
  const a = String(queue?.resolutions?.[questionId]?.answer ?? '').trim();
  return !STUCK_CHOICES.slice(1).some((c) => a === c || a.startsWith(`${c} (note:`));
}

/** Who closed a round question with its task (closeRoundQuestions): the queue, never the owner. */
const SYSTEM_BY = 'system';

/**
 * The task's own round questions ("another fix round?"): the cap (`<id>.fixcap<N>`) and the plateau (`<id>.plateau<N>`).
 * An id cut to the 40-character rule is the task's only when the question's source names the task.
 */
function roundQuestionIds(queue, id) {
  return Object.entries(queue?.question ?? {})
    .filter(([qid, q]) => {
      const m = /^(.+)\.(?:fixcap\d+(?:\.\d+)?|plateau\d+)$/.exec(qid);
      if (!m) return false;
      return m[1] === id || (String(id).startsWith(m[1]) && [`fix-round cap (${id})`, `fix-round plateau (${id})`].includes(q?.source));
    })
    .map(([qid]) => qid);
}

/**
 * FIXCAP-ANSWERED-1 (FR-171): the task is done or cancelled, so its open round questions ask for nothing any more. Each
 * is resolved by the system, already logged (no decision to enter). Any other question of the task stays open.
 * @returns {string[]} the ids closed
 */
function closeRoundQuestions(queue, o, { now = new Date().toISOString() } = {}) {
  if (!['done', 'cancelled'].includes(o?.status)) return [];
  const resolved = new Set(queue.resolved ?? []);
  const ids = roundQuestionIds(queue, o.id).filter((id) => !resolved.has(id));
  if (!ids.length) return ids;
  queue.resolved = [...resolved, ...ids];
  queue.resolutions = { ...(queue.resolutions ?? {}) };
  for (const id of ids) queue.resolutions[id] = { time: now, answer: `task ${o.status}, no round needed`, by: SYSTEM_BY, logged: true };
  return ids;
}

/** The ids of the task's questions the queue took away or closed without an answer (withdrawRoundQuestions, closeMootRounds). */
const takenAway = (o) => (Array.isArray(o?.withdrawn_questions) ? o.withdrawn_questions : []);

/**
 * The findings question `q` names, when none of them needs the owner any more; else null (also when it names none, or one
 * the task does not have). Each is closed: a LOW in any way, any other one only as fixed. A MEDIUM or HIGH the
 * orchestrator rejected or placed (--reject, --task, --batch) still waits for the owner (FR-213), and so does one whose
 * severity cannot be read (`invalid`: errorRoute.js lowFinding).
 */
function mootFindings(o, q) {
  const names = askedAbout(q);
  const items = Array.isArray(o?.review_items) ? o.review_items : [];
  const low = (x) => x.severity === 'L' && !x.invalid;
  const moot = (n) => {
    const own = items.filter((x) => findingName(x) === n);
    return own.length > 0 && own.every((x) => x.status === 'closed' && (low(x) || x.disposition?.kind === 'fixed'));
  };
  return names.length && names.every(moot) ? names : null;
}

/**
 * FIXCAP-MOOT-1 (FR-267): every finding an open round question names is a closed LOW or closed as fixed (mootFindings), so
 * it asks for nothing any more. The system resolves it, as closeRoundQuestions does, with the findings as the note; nobody
 * answered. Its id is spent (withdrawn_questions), so it never counts as a yes or a no and the next question gets another
 * id. One that names no finding (the round limit, a plateau) and an answered one stay. Mutates `queue` and `o`, its task.
 * @returns {string[]} the ids closed
 */
function closeMootRounds(queue, o, { now = new Date().toISOString() } = {}) {
  const ids = roundQuestionIds(queue, o?.id).filter((id) => !(queue.resolved ?? []).includes(id) && mootFindings(o, queue.question[id]));
  if (!ids.length) return ids;
  queue.resolved = [...(queue.resolved ?? []), ...ids];
  queue.resolutions = { ...(queue.resolutions ?? {}) };
  for (const id of ids)
    queue.resolutions[id] = { time: now, answer: `no answer needed: ${mootFindings(o, queue.question[id]).join(', ')} closed`, by: SYSTEM_BY, logged: true };
  waitNoMore(queue, o, ids, now);
  return ids;
}

/**
 * The round questions the system closed that ask for something again: closed with a task that is at work again (set back,
 * or its cancel undone), or closed with their findings (closeMootRounds) and one of those is open again in the same round.
 * In a later round that round's own question asks about it. Pure.
 */
function systemClosedRounds(queue, o) {
  if (!o || ['done', 'cancelled'].includes(o.status)) return [];
  const thisRound = (id) => Number(/\.fixcap(\d+)(?:\.\d+)?$/.exec(id)?.[1]) === fixRoundsUsed(o);
  return roundQuestionIds(queue, o.id).filter(
    (id) => queue.resolutions?.[id]?.by === SYSTEM_BY && (!takenAway(o).includes(id) || (thisRound(id) && !mootFindings(o,queue.question[id]))),
  );
}

/**
 * A round question the system closed asks for something again (systemClosedRounds): it is open again, so the owner can
 * still be asked about that round. An answer someone gave is kept. One closed with its findings goes back on the task too.
 * @returns {string[]} the ids opened again
 */
function reopenRoundQuestions(queue, o) {
  const ids = systemClosedRounds(queue, o);
  if (!ids.length) return ids;
  queue.resolved = (queue.resolved ?? []).filter((id) => !ids.includes(id));
  queue.resolutions = Object.fromEntries(Object.entries(queue.resolutions).filter(([id]) => !ids.includes(id)));
  const back = ids.filter((id) => takenAway(o).includes(id));
  if (!back.length) return ids;
  o.withdrawn_questions = takenAway(o).filter((id) => !back.includes(id));
  o.waiting_on = [...new Set([...(o.waiting_on ?? []), ...back])];
  const M = require('./logic/monitor.js');
  const open = M.openBlockOf(o);
  // As askCapQuestion: a blocker of another kind and a hold put on by hand are left as they are.
  if (o.status !== 'review' || (open && (open.code !== 'owner-question' || open.by_hand || !open.registered?.length))) return ids;
  const { block } = M.openBlock(o, 'owner-question', { note: open?.note ? null : `fix-round cap (${back.join(', ')})` });
  block.registered = [...new Set([...(block.registered ?? []), ...back])];
  return ids;
}

/** The note of a blocker the queue opened for a round question (askCapQuestion, cli/run.mjs plateau). */
const ROUND_NOTE = /^fix-round (?:cap|plateau) /;

/**
 * The owner allowed the round another way (fixCap byOwner: a file grant, or the answer about the finding), so an open
 * round question of the task asks for nothing any more. It is taken away, not resolved: nobody answered it, and the next
 * round over the cap registers its own, never under an id taken away here (withdrawn_questions, capQuestionAt). The open
 * block that waited only for it, or beside it only for answered questions, is closed.
 * @returns {string[]} the ids taken away
 */
function withdrawRoundQuestions(queue, o, { now = new Date().toISOString() } = {}) {
  const ids = roundQuestionIds(queue, o?.id).filter((id) => !(queue.resolved ?? []).includes(id));
  if (!ids.length) return ids;
  for (const id of ids) delete queue.question[id];
  waitNoMore(queue, o, ids, now);
  return ids;
}

/** The task waits no more for round questions `ids`, taken away or closed without an answer: the ids are spent, and the open block that waited for them alone is closed. */
function waitNoMore(queue, o, ids, now) {
  const rest = (list) => list.filter((id) => !ids.includes(id));
  o.withdrawn_questions = [...new Set([...takenAway(o), ...ids])];
  for (const field of ['waiting_on', 'merge_waiting_on']) if (Array.isArray(o[field])) o[field] = rest(o[field]);
  for (const b of o.blocks ?? []) {
    if (!b || b.to || b.by_hand || !b.registered?.some((id) => ids.includes(id))) continue;
    b.registered = rest(b.registered);
    // A block with another note (`ravenseat block` over this one) is a hold somebody put on by hand: it stays.
    // Another question it waited on, answered meanwhile, would have closed it (questions.js closeAnsweredBlocks).
    const over = b.registered.length ? b.registered.every((id) => (queue.resolved ?? []).includes(id)) : !b.note || ROUND_NOTE.test(b.note);
    if (over) b.to = now;
  }
}

/** The line set and cancel print for the round questions they closed, or null. */
function closedRoundLine(ids, status) {
  return ids?.length ? `Closed ${ids.join(', ')} (system: task ${status}, no round needed).` : null;
}

/** The line resume prints for the round questions withdrawRoundQuestions took away, or null. */
function withdrawnRoundLine(ids, { byOwner = true } = {}) {
  const why = byOwner ? 'the owner allowed the round another way' : 'the findings it asked about are fixed';
  return ids?.length ? `Withdrew ${ids.join(', ')} (${why}, no answer needed).` : null;
}

/** if_yes and if_no of a stuck-task question: the commands each answer leads to. `finding`: it is about an owner-call finding. */
function stuckLines(id, questionId, finding = false) {
  return {
    if_yes:
      // Kept short: a card line takes 300 characters, and both ids may be 40 (FR-231: over it, resume ended with an error).
      `One more round: ravenseat resolve ` +
      `${questionId} --choice 1 --answer "…" --by owner ${require('./ownedFilesAdd.js').OWNER_SAID}, then ravenseat resume ${id} --reason fix.` +
      (finding ? ' With added words you are asked again next round.' : ''),
    if_no: `Take it over: the queue starts no round and you act on the task yourself. Cancel: ravenseat set ${id} cancelled.`,
  };
}

/**
 * ASK-LESS-1: the guard change question with the protected files its findings name written in it (cap.guardFiles, for the
 * findings the question quotes), and the action that adds exactly those files under the change-the-guard choice alone
 * (lib/questionActions.js; resolve applies it only for the owner's own answer). Only as many as the text has room for.
 * @param {string} text the question before its last sentence `about`
 * @returns {{ text: string, actions: object|null }}
 */
function withGuardFiles(o, cap, calls, text, about) {
  const all = [...new Set(calls.flatMap((x) => cap.guardFiles?.[findingName(x)] ?? []))].slice(0, GUARD_FILES_MAX);
  const says = (files) =>
    ` "${DESIGN_CHOICES[1]}" also gives ${o.id} the protected file${files.length === 1 ? '' : 's'} the finding names: ${files.join(', ')}. No other choice adds a file.`;
  while (all.length && `${text}${says(all)}${about}`.length > CARD_TEXT_MAX) all.pop();
  if (!all.length) return { text: `${text}${about}`, actions: null };
  return { text: `${text}${says(all)}${about}`, actions: { [DESIGN_CHOICES[1]]: { task: o.id, addFiles: all } } };
}

/**
 * ASK-LESS-1: writes the cap question to the queue (queueLogic.setQuestion) with the files of a guard change named, and
 * the action beside it, which setQuestion does not take. A question that is still open keeps its text and its action.
 * @returns {{ set: string[], error: string[] }} setQuestion's answer
 */
function registerCapQuestion(queue, o, cap, { lastFailure = null } = {}) {
  const { actions, ...card } = capQuestion(o, cap, { lastFailure, files: true })[cap.questionId];
  const keep = cap.openText ? queue.question?.[cap.questionId]?.actions : actions;
  const s = require('./logic/questions.js').setQuestion(queue, { [cap.questionId]: card });
  if (!s.error.length && keep) queue.question[cap.questionId].actions = keep;
  return s;
}

/**
 * The one way a cap question goes on a task, for resume and for the last reviewer report (`early`, FIXCAP-EARLY-1): the
 * question, its id in waiting_on and the blocker owner-question. Twice is one question. An early question leaves a
 * blocker of another kind open (a red gate, a guard stop): it still holds the merge. An owner-question blocker somebody
 * opened by hand keeps its own hold: the answer or the withdrawal of this question never closes it (`ravenseat unblock`
 * does), and one that is open for another question keeps its note. Mutates `queue` and `o`, its task.
 *
 * `early` on the question: it came from the findings alone, so it goes away with them (capNotNeeded); left out while the
 * task's own track asks first (questions.js trackAsksFirst), since the owner cannot see it go. `early` on the
 * blocker: nobody has seen it yet, so it is no act of anybody (lib/reportJoin.js actedSince, capQuestionSeen). Resume
 * asks the owner: both marks go (setQuestion keeps only its own fields).
 * @returns {{ set: string[], error: string[] }} setQuestion's answer; with an error nothing else is written
 */
function askCapQuestion(queue, o, cap, { lastFailure = null, early = false } = {}) {
  const M = require('./logic/monitor.js');
  const id = cap.questionId;
  const before = queue.question?.[id];
  const open = M.openBlockOf(o);
  // What closeAnsweredBlocks lets stand in for a blocker with no `registered`: the open questions the task waited on
  // before this one. Written down now, so this one is never read as what a blocker opened by hand waits for, nor is an
  // older round question, unless the queue opened the blocker for one (ROUND_NOTE).
  const rounds = ROUND_NOTE.test(open?.note ?? '') ? [] : roundQuestionIds(queue, o.id);
  const waited = (o.waiting_on ?? []).filter((q) => q !== id && queue.question?.[q] && !rounds.includes(q) && !(queue.resolved ?? []).includes(q));
  const s = registerCapQuestion(queue, o, cap, { lastFailure });
  if (s.error.length) return s;
  // ASK-ONCE-1: one that waits for the track's own question is not shown, so it stays for the owner as a printed one does.
  const waits = require('./logic/questions.js').trackAsksFirst(queue, id).length > 0;
  if (early && !waits && (!before || before.early)) queue.question[id].early = true;
  if (!(o.waiting_on ?? []).includes(id)) o.waiting_on = [...(o.waiting_on ?? []), id];
  if (early && open && open.code !== 'owner-question') return s;
  const kept = open?.code === 'owner-question' ? open : null;
  if (kept?.by_hand) return s;
  // A blocker from before `registered` that names this question in its note is this question's own.
  if (kept && !kept.registered?.length && !String(kept.note ?? '').includes(`(${id})`)) {
    kept.registered = waited;
    if (!waited.length) return s;
  }
  const { block } = M.openBlock(o, 'owner-question', { note: kept?.note ? null : `fix-round cap ${cap.used}/${cap.max} (${id})` });
  // registered: resolve closes the block when the owner answers (U2, audit P0-4.1); without it the task sat in review.
  block.registered = [...new Set([...(block.registered ?? []), id])];
  if (!early) delete block.early;
  else if (!kept) block.early = true;
  return s;
}

/**
 * Somebody has read the review with the early question open: its blocker is then an ordinary one. `shown`: the id of a
 * question that was printed for the owner. One about findings is then the owner's to end (capNotNeeded), as after resume:
 * it ends without an answer only when every finding it names is closed as fixed or is a closed LOW (closeMootRounds). The
 * orchestrator's own --reject, --task or --batch of a MEDIUM or HIGH never ends it. Mutates `queue` and `o`, its task.
 * @returns {boolean} changed
 */
function capQuestionSeen(queue, o, shown = null) {
  const open = require('./logic/monitor.js').openBlockOf(o);
  const q = queue.question?.[shown];
  const asked = !!q?.early && askedAbout(q).length > 0;
  if (asked) delete q.early;
  if (!open?.early) return asked;
  delete open.early;
  return true;
}

/**
 * FIXCAP-EARLY-1: the cap (fixCap) whose question must be asked now, or null. Not null only when the task is in review
 * with every chosen reviewer's clean report for this commit and round in (autonomy.js reviewersDoubt), a HIGH or MEDIUM
 * in them (a round with neither starts no fix round by itself, also with an older finding still open), an open finding
 * calls for a fix round, no round has started since, and that round needs an owner answer nobody has given. Any doubt is
 * null: resume then asks, as before. Pure.
 * @param {{ reports?: object[]|null|(() => object[]|null), causes?: unknown[], fixed?: string[] }} x reports: a function
 *   is called last, so a task that needs no question costs no transcript read
 */
function capToAsk(o, queue, cfg = {}, { reports = null, causes = [], fixed = [] } = {}) {
  if (o?.status !== 'review' || !o.review_reviewers?.length || require('./logic/base.js').holdOf(o)) return null;
  if (require('./logic/attempt.js').hasOpen(o.attempts)) return null;
  // roundOf counts the fix rounds before the review, so a higher count means one has started after it.
  if (require('./reviewItems.js').gateOf(o).round !== fixRoundsUsed(o) + 1) return null;
  if (!require('./errorRoute.js').deliveryRoute(o, { cfg })) return null;
  const cap = fixCap(o, queue, cfg, { causes, fixed });
  if (cap.allowed || (queue?.resolved ?? []).includes(cap.questionId)) return null;
  const read = typeof reports === 'function' ? reports() : reports;
  return !require('./autonomy.js').reviewersDoubt(o, read) && roundHasFinding(o, read) ? cap : null;
}

/** Has the newest report of a chosen reviewer for this commit and round (each client's own) a HIGH or a MEDIUM? Pure. */
function roundHasFinding(o, reports) {
  const RI = require('./reviewItems.js');
  const { sha, round } = RI.gateOf(o);
  const mine = reports
    .filter((r) => r?.report && r.bound?.sha === sha && r.bound.round === round && Number.isFinite(Date.parse(r.time ?? '')))
    .sort((p, q) => Date.parse(p.time) - Date.parse(q.time)); // node-safety-ok: the filter let only readable times through
  return o.review_reviewers.some((type) => RI.newestPerClient(mine.filter((r) => r.type === type)).some((r) => !RI.isGreen(r)));
}

/**
 * FIXCAP-EARLY-1: are the task's open round questions about nothing any more? For an early one the findings it names are
 * closed or no longer the owner's, or one that names none (the hard limit) is left without any cause. FR-213: one resume
 * asked, or one about findings that was printed (capQuestionSeen) or registered while the track's own question was open
 * (askCapQuestion), goes away only when every finding it names is closed as fixed (a commit, --done, a green delta
 * review): the orchestrator's own --reject or --task of a MEDIUM or HIGH never answers for the owner. One with only fixed
 * findings and closed LOWs is closed by the system instead and keeps its text (closeMootRounds). A plateau question and an
 * answered one stay. Pure.
 */
function capNotNeeded(queue, o) {
  const ER = require('./errorRoute.js');
  const ids = roundQuestionIds(queue, o?.id).filter((id) => !(queue.resolved ?? []).includes(id));
  if (!ids.length) return false;
  const open = new Set(ER.ownerCalls(o).map(findingName));
  const fixed = new Set((o.review_items ?? []).filter((x) => x.status === 'closed' && x.disposition?.kind === 'fixed').map(findingName));
  return ids.every((id) => {
    const names = askedAbout(queue.question[id]);
    if (!queue.question[id].early) return names.length > 0 && names.every((n) => fixed.has(n) && !open.has(n));
    return names.length ? !names.some((n) => open.has(n)) : !ER.resumeCauses(o).length;
  });
}

/** ASK-ONCE-1: the line for a registered round question that is not shown yet (questions.js trackAsksFirst), or null. */
function capHeldLine(queue, questionId) {
  const first = require('./logic/questions.js').trackAsksFirst(queue, questionId);
  return first.length ? `Do not ask ${questionId} yet: the task's own track asks first (${first.join(', ')}). It is shown by itself when that is answered.` : null;
}

/** The whole registered question for the orchestrator to pass on, with the id the owner's answer is tied to; one line while it is not shown yet. Pure. */
function capQuestionLines(queue, questionId, { cli = 'ravenseat' } = {}) {
  const q = queue?.question?.[questionId];
  if (!q) return [];
  const held = capHeldLine(queue, questionId);
  if (held) return [`OWNER QUESTION ${questionId} is registered. ${held}`];
  return [
    `OWNER QUESTION ${questionId} (the next fix round needs the owner's answer):`,
    `  ${q.text}`,
    ...(q.context ? [`  Context: ${q.context}`] : []),
    ...(q.choices ?? []).map((c, i) => `  ${i + 1}. ${c}${c === q.recommendation ? ' (recommended)' : ''}`),
    `Ask the owner once, with ${questionId} in the sentence that ends in "?". Then: ${cli} resolve ${questionId} --choice <n> --by owner ${require('./ownedFilesAdd.js').OWNER_SAID}`,
  ];
}

/**
 * The owner question (the input for queueLogic.setQuestion) when the cap is reached or a cause needs the owner. `files`:
 * for registerCapQuestion alone, which writes the `actions` the text then speaks of.
 */
function capQuestion(o, cap, { lastFailure = null, files = false } = {}) {
  // Already asked and still open: the same text again, so setQuestion keeps every field of it.
  if (cap?.openText) return { [cap.questionId]: { type: 'question', text: cap.openText } };
  // The owner-call findings no answer for this round covers yet, as many as the question quotes; it ends with their keys
  // (askedAbout reads them).
  const left = cap?.reason === 'owner-call'
    ? require('./errorRoute.js').ownerCalls(o).filter((x) => !(cap.covered ?? []).includes(findingName(x)))
    : [];
  // One answer never covers a guard and something else (ANSWER-WIRE-FIT-1): the guard findings first, the others next.
  const security = left.filter((x) => x.cls === 'security-design');
  const onGuard = security.filter((x) => !cap.offGuard?.includes(findingName(x)));
  const calls = [onGuard.length ? onGuard : security, left.filter((x) => x.cls === 'architecture')].flatMap((list) => list.slice(0, DESIGN_QUOTED));
  const more = left.length - calls.length;
  const about = calls.length
    ? `${more ? ` ${more} more get their own question after this one.` : ''} ${ASKED_ABOUT}${calls.map((x) => `${findingName(x)} (${findingStamp(x)})`).join(', ')}.`
    : '';
  const design = designQuestion(o, cap, calls, { lastFailure });
  // The source stays the cap's: roundQuestionIds finds the task's own round questions by it.
  if (design) {
    const { text, actions } = files ? withGuardFiles(o, cap, calls, design.text, about) : { text: `${design.text}${about}`, actions: null };
    return { [cap.questionId]: { type: 'question', source: `fix-round cap (${o.id})`, ...design, text, ...(actions ? { actions } : {}) } };
  }
  const classes = calls.length ? [...new Set(calls.map((x) => x.cls))] : cap.classes;
  const why = `${lastFailure ? ` The last check: ${lastFailure}.` : ''}${routeWhy({ ...cap, classes })}`;
  return {
    [cap.questionId]: {
      type: 'question',
      text:
        `${o.id} (${titleOf(o)}) has had ${cap.used} fix round(s) (the cap is ${cap.max}) and is still not done.${why} ` +
        `Should the queue start another fix round, or do you take it over, split it or cancel it?${calls.map((x) => ` ${findingWords(x)}`).join('')}${about}`,
      recommendation: STUCK_CHOICES[0],
      choices: [...STUCK_CHOICES],
      source: `fix-round cap (${o.id})`,
      // The card (audit gap 3): what used to be the long recommendation is now the context and the consequence lines.
      category: 'technical',
      context:
        `The queue stops retrying ${o.id} by itself after ${cap.max} fix round(s) (maxFixRounds), so a task that keeps ` +
        'failing does not spend sessions without end. Read the last report and the done command output before you answer. ' +
        `A higher cap for this task: ravenseat edit ${o.id} --json '{"max_fix_rounds": N}'.${calls.length ? ANSWER_LASTS : ''}`,
      ...stuckLines(o.id, cap.questionId, calls.length > 0),
    },
  };
}

/** An owner line nobody could check: the guard did not find it in the chat, or a bracketed text stands in for one. */
const lineUnknown = (r) => !!r?.owner_said_unverified || /^\s*\[/.test(String(r?.owner_said ?? ''));

/**
 * Does some part of an owner line speak to a task, and not only mention it? `named` gives the word of a text that names
 * the task. It speaks to the task when the id leads its part ("T-1: yes", "ok T-1", "follow-up: T-1 yes") or follows a
 * command word ("start T-1"); the ids of a list before it are passed over ("approve T-2 and T-1"). In "T-2: do it as T-1
 * did" and "once T-1 is merged start T-2" T-1 is only mentioned. Another id has a digit or no lower case letter, so a
 * hyphenated word (follow-up) is none. When in doubt the answer is no: the text is then the orchestrator's.
 */
function speaksTo(line, named) {
  const { escapeRe } = require('./escapeRe.js');
  const { BARE_ASSENTS } = require('./approval/ownerLine.js');
  const { OWNER_ANSWER_COMMANDS } = require('./approval/calls.js');
  const isId = (w) => /\d/.test(w) || !/[a-z]/.test(w);
  return line.split(/[,;\n]|\.\s/).some((part) => {
    const word = named(part);
    if (!word) return false;
    const at = part.toLowerCase().search(new RegExp(`(?<![a-z0-9_])${escapeRe(word)}(?![a-z0-9_-])`));
    if (at < 0) return false;
    // The words before the id, without marks (a bullet, a quote, bold) but with a colon and the signs of a list.
    const words = part.slice(0, at).match(/[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?|[:&+/]/gu) ?? [];
    while (words.length > 1 && /^(?:[&+/]|and|og)$/i.test(words.at(-1)) && isId(words.at(-2))) words.splice(-2);
    const last = words.at(-1)?.toLowerCase();
    if (!last || OWNER_ANSWER_COMMANDS.has(last) || BARE_ASSENTS.has(words.join(' ').toLowerCase())) return true;
    return last === ':' && !words.some((w) => w.includes('-') && isId(w));
  });
}

/**
 * Is the stored owner line about `id` (a task or a question)? The line speaks to it (speaksTo), or its --reading names it
 * and quotes the line (approval/ownerSaid.js readingBindsLine); a line with a question mark anywhere, also in a quote or
 * code, answers nothing (quotesQuestion reads the raw line when each of its lines is set as a quote). The push guard
 * logs the owner's newest chat line for a call that line does not answer too, so a real line alone does not say who wrote
 * the answer. A question is named by its task's id, and a task by the id of one of its questions; another question of the
 * task does not name this one.
 */
function lineAbout(said, id) {
  const { lineTokens, namesId, quotesQuestion } =require('./approval/ownerLine.js');
  const want = String(id).toLowerCase();
  const named = (text) =>
    [...lineTokens(text, { knownId: () => true }, [want])].find((w) => namesId(new Set([w]), want) || (!want.includes('.') && w.startsWith(`${want}.`)));
  const [, line, reading] = /^(.*) \[read as: (.*)\]$/s.exec(said) ?? [null, said, null];
  if (quotesQuestion(line.replace(/^/gm, '> '))) return false;
  if (speaksTo(line, named)) return true;
  const word = named(reading);
  return !!word && require('./approval/ownerSaid.js').readingBindsLine(reading, line, [word]);
}

/**
 * FR-188: is the text of `resume <id> --answer` the owner's? Only with --by owner and an owner line about the task
 * (lineAbout): `said` (approvalAsk.js ownerSaidEntry), else `logged` (cli/owner.mjs loggedOwnerLine), or a click on the
 * board. Anything else is the orchestrator's. It names the speaker in a text; it lets nothing through.
 */
function ownerSpoke(by, { id, said = {}, logged = null, surface = null }) {
  if (!OWNER_BY.has(String(by ?? '').trim())) return false;
  const line = said?.owner_said ? said : logged ? { owner_said: logged } : null;
  return line ? !lineUnknown(line) && lineAbout(line.owner_said, id) : surface === 'board';
}

/** The line in a fix file for the text of `resume --answer`. */
const answerLine = (text, byOwner) => (byOwner ? `**The owner answers the track's question:** ${text}` : `**From the orchestrator:** ${text}`);

/**
 * FR-190: the recorded answers to the cap questions of the round after `used` fix rounds, for the fix file of an agent
 * that goes on (a new agent's mission has them, logic/questions.js answerBlock). The owner's stand with the owner mark; one
 * that cannot be verified as the owner's is the orchestrator's word, without it.
 */
function recordedAnswerLines(o, queue, used, mark) {
  const out = [];
  for (let n = 1, id = capQuestionAt(o, used); (queue?.resolved ?? []).includes(id); id = capQuestionAt(o, used, ++n)) {
    const r = queue.resolutions?.[id];
    if (!r?.answer || r.by === SYSTEM_BY) continue;
    out.push(
      OWNER_BY.has(r.by) && !lineUnknown(r) && (r.owner_said == null || lineAbout(r.owner_said, id)) // no line: the board or a terminal
        ? `${require('./ownerMark.js').tag(`**The owner's answer to ${id}**`, mark)} "${r.answer}"`
        : `**From the orchestrator** (the recorded answer to ${id}): "${r.answer}"`,
    );
  }
  return out;
}

/**
 * The changed and new files not committed in the worktree(s) that have `branch` checked out; [] when none has it, null
 * when git could not tell, or when none has it and a worktree beside the main one is detached or on a branch that is not
 * another task's in the queue: that may be the track's own (IN-16, trackWorktree), with work this cannot see. The name
 * alone says nothing: a track can make its own queue/T-1-wip. Names only, not `git status`: cli/context.mjs git() trims, which cuts a status line's first path.
 * @param {string} branch @param {(args: string[]) => string|null} git
 * @param {{ id: string, branch?: string|null }[]} [tasks] the queue's tasks
 */
function uncommittedFiles(branch, git, tasks = []) {
  const list = git(['worktree', 'list', '--porcelain']);
  if (list == null) return null;
  const holders = require('./logic/attempt.js').branchHolders(list, branch);
  const prefix = branch.slice(0, branch.lastIndexOf('/') + 1);
  const others = new Set((tasks ?? []).map((o) => `branch refs/heads/${o?.branch ?? `${prefix}${o?.id}`}`));
  const otherTask = (b) => b.split(/\r?\n/).some((l) => others.has(l));
  // A prunable worktree's folder is gone, so it holds nothing.
  const unknown = (b) => !!b.trim() && !/^prunable\b/m.test(b) && !otherTask(b);
  if (!holders.length && list.split(/\r?\n\r?\n/).slice(1).some(unknown)) return null;
  const out = [];
  for (const { dir } of holders) {
    for (const args of [['diff', '--name-only', '--no-renames', '-z', 'HEAD'], ['ls-files', '--others', '--exclude-standard', '-z']]) {
      const names = git(['-C', dir, ...args]);
      if (names == null) return null;
      out.push(...names.split('\0').filter(Boolean));
    }
  }
  return out;
}

/**
 * FR-186: the causes of a fix round, with a security-design finding counted as code when the round can only correct a
 * text: a class U task that owns nothing but unprotected .md and .txt files and has no commit. No guard can change there,
 * so the owner is not asked. The same list comes back, and the owner is asked as before, in every other case: an unknown
 * commit count, uncommitted files that are not such text, an architecture cause, or a round question the owner answered
 * with a no.
 * @param {number|null} commits the commits on the task's branch ahead of the base; null when they could not be counted
 * @param {string[]|null} uncommitted uncommittedFiles of the task's branch
 */
function textOnlyCauses(o, queue, cfg, causes, commits, uncommitted) {
  const ER = require('./errorRoute.js');
  const OFA = require('./ownedFilesAdd.js');
  const classes = causes.map(ER.classify);
  if (o?.class !== 'U' || commits !== 0 || !classes.includes('security-design') || classes.includes('architecture')) return causes;
  const guarded = OFA.protectedList(cfg?.protectedPaths);
  const text = (f) => typeof f === 'string' && /^[^*?]+\.(?:md|txt)$/i.test(f) && !OFA.isProtected(f, guarded);
  if (!uncommitted || ![...(o.owned_files ?? []), ...uncommitted].every(text) || ['owner_db', 'shared_patch', 'hotspot_patch'].some((k) => o[k]?.length)) return causes;
  if (roundQuestionIds(queue, o.id).some((id) => (queue.resolved ?? []).includes(id) && !answerAllowsRound(queue, id))) return causes;
  return causes.map((c, i) => (classes[i] === 'security-design' ? { source: 'finding', class: 'correctness' } : c));
}

/** The lines in the track block (the mission) when the task has a done command; null without one. */
function doneWhenBlock(o) {
  const d = typeof o?.done_when === 'string' ? o.done_when.trim() : '';
  if (!d) return null;
  return [
    `**Done command (binding):** \`${d}\` must exit 0 in your worktree. Run it yourself, from the worktree root, before`,
    'you report DONE, and say in the report that it was green. The orchestrator runs it again before review and merge; a',
    'red run gives a fix round, never a merge.',
  ].join('\n');
}

/**
 * The worktree that has `branch` checked out, from `git worktree list --porcelain`; null when none has it (the track's
 * worktree was cleaned up or detached).
 */
function worktreeFor(porcelain, branch) {
  for (const block of String(porcelain ?? '').split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    if (!lines.includes(`branch refs/heads/${branch}`)) continue;
    const w = lines.find((l) => l.startsWith('worktree '));
    if (w) return w.slice('worktree '.length);
  }
  return null;
}

/**
 * IN-16: the worktree for a track's checks. The one with the branch checked out; when none has it, a worktree (never the
 * main one, the first block) whose HEAD is detached at exactly the branch's tip `tip`, which holds the same files (an
 * agent that ran `git checkout <sha>` leaves this). A detached HEAD at any other commit is not used: that tree is not
 * the delivery. Friction: none, it only finds a folder where the refusal used to stop (no setting).
 * @returns {{ path: string, detached: boolean } | null}
 */
function trackWorktree(porcelain, branch, tip) {
  const checkedOut = worktreeFor(porcelain, branch);
  if (checkedOut) return { path: checkedOut, detached: false };
  if (!tip) return null;
  const blocks = String(porcelain ?? '').split(/\r?\n\r?\n/).filter((b) => b.trim());
  for (const block of blocks.slice(1)) {
    const lines = block.split(/\r?\n/);
    if (!lines.includes('detached') || !lines.includes(`HEAD ${tip}`)) continue;
    const w = lines.find((l) => l.startsWith('worktree '));
    if (w) return { path: w.slice('worktree '.length), detached: true };
  }
  return null;
}

module.exports = {
  trackWorktree,
  DONE_WHEN_MAX,
  MAX_FIX_ROUNDS_LIMIT,
  DEFAULT_TIMEOUT_SEC,
  DEFAULT_TAIL_LINES,
  DEFAULT_MAX_FIX_ROUNDS,
  doneWhenErrors,
  doneWhenWarning,
  doneCheckSetup,
  tailOf,
  runDoneWhen,
  doneCheckReport,
  maxFixRoundsFor,
  fixRoundsUsed,
  capQuestionId,
  fixCap,
  answerAllowsRound,
  SYSTEM_BY,
  closeRoundQuestions,
  closeMootRounds,
  systemClosedRounds,
  reopenRoundQuestions,
  withdrawRoundQuestions,
  closedRoundLine,
  withdrawnRoundLine,
  capQuestion,
  registerCapQuestion,
  askCapQuestion,
  capQuestionSeen,
  capToAsk,
  capNotNeeded,
  capHeldLine,
  capQuestionLines,
  ownerSpoke,
  answerLine,
  recordedAnswerLines,
  uncommittedFiles,
  textOnlyCauses,
  askedAbout,
  plainYes,
  roundQuestionIds,
  STUCK_CHOICES,
  stuckLines,
  doneWhenBlock,
  worktreeFor,
  ACCEPTANCE_MAX,
  ACCEPTANCE_TEXT_MAX,
  ACCEPTANCE_TITLE,
  LOCKED_FIELDS,
  acceptanceErrors,
  acceptanceList,
  lockStarted,
  doneLockError,
  acceptanceBlock,
  partCriteria,
  gapCriteriaBlock,
};
