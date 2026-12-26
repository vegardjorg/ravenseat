// =============================================================
// questionActions.js: an owner question whose option carries a machine-readable action (OWN-APPLY, FR-59).
//
// Why: the owner answered "add both files" to an ownership question (Q-<id>-FILES, OWN-TESTS, PERM-4c) through decide,
// and the orchestrator then had to type `ravenseat edit <id> --files ... --by owner`, which raised a second guard ask on
// the owner's phone at night. Now the option carries the change itself and resolve applies it in the same command.
//
// The shape, on the registered question (beside `choices`):
//   actions: { "<choice text>": { task: "<task id>", addFiles: ["a", "b"] } }
// Keyed by the choice's TEXT, not its number: a later change of the choices can never move an action to another option
// (an option whose text is gone has no action).
//
// The rules (the callers enforce them; cli/owner.mjs question and resolve):
//   - Written only with `ravenseat question <id> --action "<n|choice>=<task>:a,b"` (or `actions` in a --file), checked
//     here (actionsError), and never on a question that already has an answer (a track cannot add an action to a
//     question the owner has answered).
//   - Applied only by resolve --choice with --by owner (or theBoard), outside a track, on a question that had NO answer
//     before this resolve, from the question as it is under the same lock as the answer. Append, never replace; the same
//     checks as `edit --add-files --by owner` (lib/ownedFilesAdd.js addFilesPlan with owner: no hotspot, no file another
//     active task owns, repo-relative).
//   - An option without an action changes nothing.
//   - RESOLVE-GRANT-APPLY-1 (FR-146): a FILE GRANT registered without --action ("Grant <file> to <task>?", one choice
//     "Grant ..."/"Add the files") has the action its text names (effectiveActions); resolve refuses a grant pick that
//     would leave a file of it unowned, so a grant is never closed with its files left out.
//   - DECIDE-GRANT-1 (FR-166): so has a question whose recommended choice starts with "Add" or "Grant" and whose if_yes
//     holds one `edit <task> --add-files <files> --by owner` command: exactly those files, for that task.
//   - GRANT-AUTO-3: a track's file grant goes through the grant rules first (settleGrants): a granted file is added at
//     once and leaves the question, and a question about files alone with none left is not registered.
// Pure: no file or process access (settleGrants gets the rules as `plan` and `decide`). Tested in
// lib/__tests__/questionActions.test.ts.
// =============================================================
'use strict';

const OFA = require('./ownedFilesAdd.js');

/** A task id as the queue writes them (the same form as a question's `after` ids). */
const TASK_ID = /^[A-Za-z0-9ÆØÅæøå][A-Za-z0-9ÆØÅæøå._-]{0,59}$/;
/** At most this many files per action: an ownership answer, not a bulk import. */
const ACTION_MAX_FILES = 30;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Reads one `--action` value: `<choice number or text>=<task>:<a,b>`. The task and files come after the LAST "=" so a
 * choice text with "=" in it still reads; the files are splitFiles (normalised, no duplicates).
 * @returns {{ choice: string, task: string, addFiles: string[] } | { error: string }}
 */
function parseActionArg(text) {
  const s = String(text ?? '').trim();
  const eq = s.lastIndexOf('=');
  const usage = '--action "<choice number or text>=<task>:a,b"';
  if (eq <= 0) return { error: `${usage}: missing "="` };
  const choice = s.slice(0, eq).trim();
  const rest = s.slice(eq + 1).trim();
  const colon = rest.indexOf(':');
  if (colon <= 0) return { error: `${usage}: missing "<task>:" before the files` };
  const task = rest.slice(0, colon).trim();
  const addFiles = OFA.splitFiles(rest.slice(colon + 1));
  return { choice, task, addFiles };
}

/**
 * The choice text an --action names (a 1-based number or the text, ignoring case), or null.
 * @param {string[]} choices
 */
function choiceOf(choices, pick) {
  const list = Array.isArray(choices) ? choices : [];
  const s = String(pick ?? '').trim();
  if (/^\d+$/.test(s)) return list[Number(s) - 1] ?? null;
  return list.find((c) => String(c).toLowerCase() === s.toLowerCase()) ?? null;
}

/**
 * The errors for an `actions` value against the question's choices. Empty when valid.
 * @param {unknown} actions { "<choice text>": { task, addFiles } }
 * @param {string[]} choices the question's choices (after the write)
 * @param {{ taskIds?: string[]|null }} o taskIds: the queue's task ids (an unknown task is refused); null skips that check
 */
function actionsError(actions, choices, { taskIds = null } = {}) {
  if (!isObject(actions)) return ['actions must be an object { "<choice text>": { task, addFiles: [...] } }'];
  const list = Array.isArray(choices) ? choices : [];
  if (!list.length) return ['actions need choices: an action belongs to one option (--choice ...)'];
  const out = [];
  for (const [key, act] of Object.entries(actions)) {
    if (!list.includes(key)) {
      out.push(`action for "${key}": not one of the choices (${list.join(' / ')}), word for word`);
      continue;
    }
    if (!isObject(act)) {
      out.push(`action for "${key}": must be { task, addFiles: [...] }`);
      continue;
    }
    const unknown = Object.keys(act).filter((k) => !['task', 'addFiles'].includes(k));
    if (unknown.length) out.push(`action for "${key}": unknown field ${unknown.join(', ')}`);
    if (typeof act.task !== 'string' || !TASK_ID.test(act.task)) out.push(`action for "${key}": task must be a task id`);
    else if (Array.isArray(taskIds) && !taskIds.includes(act.task)) out.push(`action for "${key}": unknown task ${act.task}`);
    const files = act.addFiles;
    if (!Array.isArray(files) || !files.length || files.some((f) => typeof f !== 'string'))
      out.push(`action for "${key}": addFiles must be a list of 1-${ACTION_MAX_FILES} repo-relative files`);
    else if (files.length > ACTION_MAX_FILES) out.push(`action for "${key}": at most ${ACTION_MAX_FILES} files`);
    else
      for (const f of files) {
        const p = OFA.splitFiles(f)[0] ?? '';
        const bad = OFA.pathError(p);
        if (bad || p !== f) out.push(`action for "${key}": ${JSON.stringify(f)} ${bad ?? `is not in canonical form (${p})`}`);
      }
  }
  return out;
}

/**
 * The actions from parsed `--action` values, merged over the question's earlier ones. Errors when a value does not
 * parse or names no choice.
 * @returns {{ actions: object, error: string[] }}
 */
function actionsFromArgs(values, choices, previous = null) {
  const actions = isObject(previous) ? { ...previous } : {};
  const error = [];
  for (const v of values ?? []) {
    const p = parseActionArg(v);
    if (p.error) {
      error.push(p.error);
      continue;
    }
    const key = choiceOf(choices, p.choice);
    if (key == null) {
      error.push(`--action "${p.choice}": not one of the choices (${(choices ?? []).map((c, i) => `${i + 1}. ${c}`).join(', ')})`);
      continue;
    }
    actions[key] = { task: p.task, addFiles: p.addFiles };
  }
  return { actions, error };
}

/**
 * RESOLVE-GRANT-APPLY-1 (FR-146): a FILE GRANT question registered without --action ("Grant <file> to <task> ...?",
 * choices "Grant the file" / "Leave as findings"). Its granting choice starts with "Grant", or "Add" + "the file(s)"
 * / "path(s)"; the text starts "Grant|Add <paths> to <task>". Only words that look like paths (a "/" or a file
 * extension) are files.
 */
const GRANT_TEXT = /^\s*(?:grant|add)\s+(.+?)\s+to\s+([A-Za-z0-9ÆØÅæøå][A-Za-z0-9ÆØÅæøå._-]{0,59}?)(?=['’]s\b|[\s?,:;!)]|\.(?:\s|$)|$)/i;
const GRANT_CHOICE = /^\s*(?:grant\b|add\s+(?:the\s+|both\s+|all\s+)?(?:\d+\s+)?(?:protected\s+)?(?:files?|paths?)\b)/i;
const PATH_WORD = /\/|\.[A-Za-z0-9]{1,10}$/;

/** True when a choice text reads as granting files ("Grant the file", "Add the files"). Pure. */
function grantChoice(text) {
  return typeof text === 'string' && GRANT_CHOICE.test(text);
}

/**
 * The grant a question's text names: { task, addFiles } or null (no "Grant|Add <paths> to <task>" text, or a path
 * word that is no valid repo path: fail closed, no partial reading). Pure.
 */
function grantOfText(text) {
  const m = GRANT_TEXT.exec(String(text ?? ''));
  if (!m) return null;
  const task = m[2];
  if (!TASK_ID.test(task)) return null;
  const files = [];
  for (const w of m[1].split(/,|\s+and\s+|\s+/)) {
    const t = w.trim().replace(/^[`'"(<[]+|[`'")>\]]+$/g, '');
    if (!t || !PATH_WORD.test(t)) continue;
    const p = OFA.splitFiles(t)[0] ?? '';
    if (!p || OFA.pathError(p)) return null;
    if (!files.includes(p)) files.push(p);
  }
  return files.length && files.length <= ACTION_MAX_FILES ? { task, addFiles: files } : null;
}

/** True when a question's text is shaped as a file grant ("Grant|Add <something like a path> to <task>"). Pure. */
function grantShapedText(text) {
  const m = GRANT_TEXT.exec(String(text ?? ''));
  return !!m && m[1].split(/,|\s+/).some((w) => PATH_WORD.test(w.replace(/[`'")>\]]+$/, '')));
}

/** DECIDE-GRANT-1: the owner's edit command as a card's if_yes writes it. */
const GRANT_COMMAND = /\bedit\s+(\S+)\s+--add-files\s+(.+?)\s+--by\s+owner\b/i;

/**
 * DECIDE-GRANT-1 (FR-166): the grant a card's if_yes names with the command `edit <task> --add-files <files> --by owner`,
 * as { task, addFiles }, or null. Exactly one such command, and every word of its list a valid repo path: anything else
 * is read as no grant. Pure.
 */
function grantOfCommand(text) {
  const s = String(text ?? '');
  if (s.split('--add-files').length !== 2) return null;
  const m = GRANT_COMMAND.exec(s);
  if (!m || !TASK_ID.test(m[1])) return null;
  const files = [];
  for (const raw of m[2].split(/[\s,]+/)) {
    const w = raw.replace(/^[`'"]+|[`'"]+$/g, ''); // the list, or each path in it, may stand in quotes
    if (!w) continue;
    const p = PATH_WORD.test(w) ? (OFA.splitFiles(w)[0] ?? '') : '';
    if (!p || OFA.pathError(p)) return null;
    if (!files.includes(p)) files.push(p);
  }
  return files.length && files.length <= ACTION_MAX_FILES ? { task: m[1], addFiles: files } : null;
}

/**
 * RESOLVE-GRANT-APPLY-1 (FR-146): the question's actions, as stored, or, for a question with none, the one read from a
 * FILE GRANT text (grantOfText) on its single granting choice (grantChoice). DECIDE-GRANT-1 (FR-166): or the one its
 * if_yes command names (grantOfCommand), on the recommended choice, when that choice says it adds or grants something.
 * null when none. `answered`: the question has its answer, so if_yes is not read: only the text is frozen then, and an
 * if_yes written later is not what the owner answered. Pure.
 */
function effectiveActions(q, { answered = false } = {}) {
  if (!isObject(q)) return null;
  if (isObject(q.actions)) return q.actions;
  const choices = Array.isArray(q.choices) ? q.choices.filter((c) => typeof c === 'string') : [];
  const granting = choices.filter(grantChoice);
  const act = granting.length === 1 ? grantOfText(q.text) : null;
  if (act) return { [granting[0]]: act };
  // A grant text that names a path but cannot be read stays unread, so resolve refuses it (grantWithoutAction).
  if (answered || grantShapedText(q.text)) return null;
  const said = typeof q.recommendation === 'string' ? q.recommendation.trim().toLowerCase() : '';
  const recommended = said ? choices.find((c) => c.trim().toLowerCase() === said) : null;
  if (!recommended || !/^\s*(?:add|grant)\b/i.test(recommended)) return null;
  const named = grantOfCommand(q.if_yes);
  return named ? { [recommended]: named } : null;
}

/**
 * True when picking `choiceText` on `q` reads as a file grant (a granting choice on a "Grant|Add ... to <task>" text)
 * that has no action resolve could apply: resolve refuses it rather than closing it as granted with nothing added. Pure.
 */
function grantWithoutAction(q, choiceText) {
  return grantChoice(choiceText) && !actionFor(q, choiceText) && grantShapedText(q?.text);
}

/** The action of the picked choice on question `q`, or null (no actions, or none for that option). `answered`: see effectiveActions. */
function actionFor(q, choiceText, { answered = false } = {}) {
  const actions = effectiveActions(q, { answered });
  if (!actions || choiceText == null) return null;
  if (!Array.isArray(q.choices) || !q.choices.includes(choiceText)) return null;
  const act = Object.hasOwn(actions, choiceText) ? actions[choiceText] : null;
  return isObject(act) && typeof act.task === 'string' && Array.isArray(act.addFiles) ? act : null;
}

/** The option text for decide and the lists: "adds 2 files to OF-1". */
function actionText(act) {
  if (!act) return '';
  const n = act.addFiles.length;
  return `adds ${n} file${n === 1 ? '' : 's'} to ${act.task}`;
}

/** The choice lines with the action after each option that has one ("1. Add both (recommended) · adds 2 files to OF-1"). */
function choiceActionLines(q, lines) {
  return (lines ?? []).map((line, i) => {
    const act = actionFor(q, q?.choices?.[i]);
    return act ? `${line} · ${actionText(act)}` : line;
  });
}

/**
 * Applies an action to the queue (append to owned_files, never replace) with the owner's add rules. Changes `queue`
 * only when something is added.
 * @param {object} queue
 * @param {{ task: string, addFiles: string[] }} act
 * @param {{ protectedPaths?: string[], isHotspot?: (p: string) => boolean, ownershipErrors?: (o: object) => string[], now?: string, by?: string }} o
 * @returns {{ task: string, error: string|null, add: string[], already: string[], refused: { path: string, reason: string }[] }}
 */
function applyAction(queue, act, { protectedPaths = [], isHotspot = () => false, ownershipErrors = () => [], now = new Date().toISOString(), by = 'owner' } = {}) {
  const out = { task: act?.task ?? '?', error: null, add: [], already: [], refused: [] };
  const o = (queue?.tasks ?? []).find((x) => x?.id === act?.task);
  if (!o) return { ...out, error: `unknown task ${act?.task}` };
  const plan = OFA.addFilesPlan(o, OFA.splitFiles((act.addFiles ?? []).join(',')), {
    tasks: queue.tasks,
    protectedPaths,
    isHotspot,
    owner: true,
  });
  if (plan.error) return { ...out, error: plan.error };
  const result = { ...out, add: plan.add, already: plan.already, refused: plan.refused.map((r) => ({ path: r.path, reason: r.reason })) };
  if (!plan.add.length) return result;
  const next = [...(o.owned_files ?? []), ...plan.add];
  const bad = ownershipErrors({ ...o, owned_files: next });
  if (bad.length) return { ...result, add: [], error: `invalid change: ${bad.join('; ')}` };
  o.owned_files = next;
  o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} ${OFA.addedRemark(plan.add, { by })}`];
  o.edited_at = now;
  return result;
}

/** GRANT-AUTO-3: the category of a question that is only about files; every other one holds a choice for the owner. */
const FILES_ONLY = 'technical';
/** GRANT-AUTO-3: the start of the context line that names the files the rules have granted. */
const GRANTED_NOTE = 'Granted by the rules already, not part of this question:';
/** The longest context a question may have (lib/logic/questions.js QUESTION_MAX_TEXT); a longer one gets no note. */
const CONTEXT_MAX = 4000;

/**
 * GRANT-AUTO-3 (owner 22.12): before a track's question reaches the owner, every file of its file grants goes through
 * the checks of `edit --add-files` (`plan`: cli/taskEdit.mjs trackFilesPlan) and the grant rules (`decide`:
 * lib/grantDecision.js grantDecision), and stays in the question when either asks or refuses: the add takes an unprotected
 * settings.json or secrets file without a question, and once the track asks about one the owner answers. A granted file
 * is added to the task at once, with the same remarks, and leaves the question. A question that is only about files (FILES_ONLY) and has none left is taken out, so the owner is not asked. One in any other category holds a
 * choice, so it always stays. Runs in the edit that registers the questions, so the grant and the question are saved
 * together or not at all. When a task's grant cannot be recorded (a remark, an ownership error), that task gets
 * nothing and its files stay in the question.
 * @param {object} queue changed in place
 * @param {string[]} ids the question ids just set
 * @param {{ taskIds: string[], decide: (task: object, path: string) => { decision: string },
 *   plan: (task: object, files: string[]) => { error: string|null, add: string[], already: string[], granted: { path: string, reason: string }[] },
 *   ownershipErrors?: (o: object) => string[], isNew?: (qid: string) => boolean, now?: string,
 *   record?: (granted: { path: string, reason: string }[]) => string }} o
 *   taskIds: the track's own tasks (another task's files are never settled here); isNew: was the question registered by
 *   this command? One that was there before and that a task waits on is kept, so nothing waits on a question that is gone.
 * @returns {{ granted: { task: string, add: string[], auto: { path: string, reason: string }[] }[], dropped: string[] }}
 */
function settleGrants(queue, ids, { taskIds, decide, plan, ownershipErrors = () => [], isNew = () => true, now = new Date().toISOString(), record = OFA.grantedRemark }) {
  const closed = new Set([...(queue.resolved ?? []), ...Object.keys(queue.resolutions ?? {})]);
  const open = (ids ?? []).filter((qid) => isObject(queue.question?.[qid]) && !closed.has(qid));
  const grantsOf = (qid) =>
    Object.entries(effectiveActions(queue.question[qid]) ?? {}).filter(([, act]) => isObject(act) && taskIds.includes(act.task) && Array.isArray(act.addFiles));
  const granted = [];
  const settled = new Map();
  for (const id of taskIds) {
    const o = (queue.tasks ?? []).find((x) => x?.id === id);
    const files = [...new Set(open.flatMap((qid) => grantsOf(qid).filter(([, act]) => act.task === id).flatMap(([, act]) => OFA.splitFiles(act.addFiles.join(',')))))];
    if (!o || !files.length) continue;
    try {
      const { GRANT } = require('./grantDecision.js');
      const { error, add, already, granted: auto } = plan(o, files.filter((p) => decide(o, p).decision === GRANT));
      if (error) continue;
      if (add.length) {
        const owned_files = [...(o.owned_files ?? []), ...add];
        const bad = ownershipErrors({ ...o, owned_files });
        if (bad.length) continue;
        const lines = [OFA.addedRemark(add), ...(auto.length ? [record(auto)] : [])];
        o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), ...lines.map((l) => `${now} ${l}`)];
        o.owned_files = owned_files;
        granted.push({ task: id, add, auto });
      }
      settled.set(id, new Set([...add, ...already]));
    } catch {
      // error-ignored: fails closed, a grant that cannot be decided or recorded gives nothing and the owner is asked
    }
  }
  const dropped = open.filter((qid) => settleQuestion(queue, qid, grantsOf(qid), settled, isNew(qid)));
  return { granted, dropped };
}

/** Takes the settled files out of one question (settleGrants). True when the question itself was taken out. */
function settleQuestion(queue, qid, grants, settled, isNew) {
  const q = queue.question[qid];
  const gone = new Set();
  const next = { ...effectiveActions(q) };
  for (const [choice, act] of grants) {
    const done = settled.get(act.task);
    const files = OFA.splitFiles(act.addFiles.join(','));
    const left = files.filter((p) => !done?.has(p));
    for (const p of files) if (done?.has(p)) gone.add(p);
    if (left.length === files.length) continue;
    if (left.length) next[choice] = { ...act, addFiles: left };
    else delete next[choice];
  }
  if (!gone.size) return false;
  const waits = (queue.tasks ?? []).some((o) => [...(o?.waiting_on ?? []), ...(o?.merge_waiting_on ?? []), ...(o?.blocks ?? []).flatMap((b) => b?.registered ?? [])].includes(qid));
  if (q.category === FILES_ONLY && !Object.keys(next).length && (isNew || !waits)) {
    delete queue.question[qid];
    return true;
  }
  // An option whose text still reads as a file grant keeps its action (the files are owned by now, so it adds nothing):
  // without one, resolve refuses the pick (grantWithoutAction).
  for (const [choice, act] of grants) if (!next[choice] && grantWithoutAction({ ...q, actions: next }, choice)) next[choice] = act;
  if (Object.keys(next).length) q.actions = next;
  else delete q.actions;
  const context = [String(q.context ?? '').split(` ${GRANTED_NOTE}`)[0], `${GRANTED_NOTE} ${[...gone].join(', ')}.`].join(' ').trim();
  if (context.length <= CONTEXT_MAX) q.context = context;
  return false;
}

/** What `question` prints after settleGrants: the granted files, and for a question that is gone that the track goes on. */
function settledLines({ granted, dropped }) {
  const out = granted.map(
    (g) =>
      `GRANTED: ${g.task} owns ${g.add.join(', ')} now, without the owner (merge.autoAgreed; listed at receive)` +
      `${g.auto.length ? `: ${g.auto.map((x) => `${x.path} (${x.reason})`).join(', ')}` : ''}.`,
  );
  for (const qid of dropped) out.push(`NOT ASKED: ${qid} is not registered, the rules grant every file in it. Go on with the work.`);
  return out;
}

/**
 * AUTO-PARK-3: the one info line a FILE GRANT card shows (decide, the question list): which files go to which task, why
 * and the recommendation. Display only, no dialog: the one dialog is the owner's answer, which applies the grant.
 * null for a question with no action that adds files. Pure.
 */
function grantInfoLine(q) {
  const all = effectiveActions(q);
  const acts = all ? Object.values(all) : [];
  const grants = acts.filter((x) => isObject(x) && typeof x.task === 'string' && Array.isArray(x.addFiles) && x.addFiles.length);
  if (!grants.length) return null;
  const what = grants.map((x) => `${x.addFiles.join(', ')} to ${x.task}`).join('; ');
  const short = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);
  const why = String(q?.context ?? '').trim().replace(/\s+/g, ' ');
  const rec = String(q?.recommendation ?? '').trim();
  return `File grant: ${what}${why ? `; why: ${short(why, 160)}` : ''}${rec ? `; recommended: ${short(rec, 80)}` : ''} (your answer applies it; approve resumes the parked task).`;
}

/** The one line resolve prints for an applied (or refused) action. */
function resultLine(sp, r) {
  if (r.error) return `ACTION ${sp}: not applied (${r.error}); nothing changed.`;
  const parts = [];
  if (r.add.length) parts.push(`added ${r.add.join(', ')} to ${r.task} owned_files`);
  if (r.already.length) parts.push(`already owned: ${r.already.join(', ')}`);
  if (r.refused.length) parts.push(`NOT ADDED: ${r.refused.map((x) => `${x.path} (${x.reason})`).join('; ')}`);
  return `ACTION ${sp}: ${parts.join('; ') || 'nothing to add'}.`;
}

/**
 * The ready `question` command for an ownership question whose first option adds `files` to task `id` (receive's
 * OWNER line, and add/fill for protected paths a mission names): the full card, and `--action` on option 1, so the
 * owner's one answer applies the change. Paths are joined as given (normalised by the caller, no quotes or spaces).
 */
function filesQuestionCommand(id, files, { cli = 'ravenseat' } = {}) {
  const list = (files ?? []).join(',');
  const n = (files ?? []).length;
  return (
    `${cli} question Q-${id}-FILES --text "Add ${n} protected path(s) to ${id}'s owned_files: ${list}?" --category technical ` +
    `--context "${id} changes or needs them and does not own them; the merge stops on them." ` +
    `--if-yes "${id} owns them; the answer adds them, no second command." --if-no "They stay unowned; the merge stops until they are reverted." ` +
    `--recommendation "Add the files" --choice "Add the files" --choice "Leave them out" --action "1=${id}:${list}"`
  );
}

/** The choice a stored answer picked: resolve writes the choice's text, or "<choice> (note: ...)". null for free text. */
function answeredChoice(answer, choices) {
  const s = typeof answer === 'string' ? answer.trim() : '';
  if (!s) return null;
  return (Array.isArray(choices) ? choices : []).find((c) => s === c || s.startsWith(`${c} (note:`)) ?? null;
}

/**
 * FR-63: the file grants for task `id` that are not in its owned_files yet, one per registered question whose options
 * add files to it. Answered with a granting choice: the files of that choice the task does not own (the answer was
 * stored but its action did not run, e.g. a resolve without --by owner). Not answered yet: the files any of its
 * granting options would add. A "no" (a choice without an action for the task) or files already owned: nothing. Pure.
 * ASK-LESS-1: never a fix-round question (lib/doneCheck.js registerCapQuestion), as in lib/autoUnblock.js grantCard: it
 * asks what a guard should do, its files only follow one choice, and resolve refuses that choice when they are not added.
 * @param {{ tasks?: object[], question?: object, resolutions?: object }} queue
 * @param {string} id the task
 * @returns {{ question: string, answered: boolean, choice: string|null, option: number, files: string[] }[]}
 */
function ungrantedFiles(queue, id) {
  const o = (queue?.tasks ?? []).find((x) => x?.id === id);
  const owned = new Set(Array.isArray(o?.owned_files) ? o.owned_files : []);
  const out = [];
  for (const [qid, q] of Object.entries(isObject(queue?.question) ? queue.question : {})) {
    if (/^fix-round cap \(/.test(String(q?.source ?? ''))) continue;
    const choices = Array.isArray(q?.choices) ? q.choices : [];
    const answer = isObject(queue?.resolutions?.[qid]) ? queue.resolutions[qid].answer : null;
    const answered = answer != null;
    const mine = choices.filter((c) => actionFor(q, c, { answered })?.task === id);
    if (!mine.length) continue;
    const choice = answered ? answeredChoice(answer, choices) : null;
    if (answered && !mine.includes(choice)) continue;
    const want = answered ? actionFor(q, choice, { answered }).addFiles : mine.flatMap((c) => actionFor(q, c).addFiles);
    const files = [...new Set(want)].filter((f) => !owned.has(f));
    // option: the 1-based number of the (first) granting choice, for the resolve line.
    if (files.length) out.push({ question: qid, answered, choice, option: choices.indexOf(choice ?? mine[0]) + 1, files });
  }
  return out;
}

/**
 * FR-63: the refusal resume --answer prints when ungrantedFiles holds an answered grant (a round started before the files
 * are owned comes back PARTIAL): per question the grant line that puts the files in owned_files. null when there is none.
 * FRIC-CARDS-1: an unanswered question never refuses. It can be about something else than this answer, it stays open for
 * the owner, and its answer adds the files later.
 */
function answerRefusal(id, pending, { cli = 'ravenseat' } = {}) {
  const granted = (Array.isArray(pending) ? pending : []).filter((p) => p.answered);
  if (!granted.length) return null;
  const lines = granted.map((p) => `  ${p.question} (answered "${p.choice}"): ${cli} edit ${id} --add-files ${p.files.join(',')} --by owner ${OFA.OWNER_SAID}`);
  return [
    `${id}: resume --answer refused: a file grant for ${id} is not in its owned_files yet, and a round started now comes back PARTIAL. Grant first, then resume again:`,
    ...lines,
  ].join('\n');
}

module.exports = {
  ungrantedFiles,
  answerRefusal,
  filesQuestionCommand,
  ACTION_MAX_FILES,
  parseActionArg,
  choiceOf,
  actionsError,
  actionsFromArgs,
  actionFor,
  grantChoice,
  grantOfText,
  effectiveActions,
  grantWithoutAction,
  actionText,
  choiceActionLines,
  applyAction,
  settleGrants,
  settledLines,
  resultLine,
  grantInfoLine,
};
