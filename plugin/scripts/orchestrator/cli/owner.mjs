// =============================================================
// cli/owner.mjs: the owner's commands: question, resolve, resolutions, approve, proposals and qa.
//
// The owner questions (registered texts and the answers that let waiting tasks go on), approve (proposed -> waiting),
// the auto-accept rules for agent proposals, and the QA list (ok, deviation with a fix task, evidence, auto).
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueQuestion.test.ts, queueAnswer.test.ts, queueProposals.test.ts, queueQaEvidence.test.ts.
// =============================================================

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  a, autoAcceptContext, autoAcceptRules, autoCleanFocus, CLI, CONFIG, cut, die, edit, FOLDER, focusCleanOut, GIT_ROOT, HERE, L, positional,
  PR, PREFIX, queueBranchId, read, require, SF, val, WIDTH,
} from './context.mjs';
import { guardWeakening, logWeakened } from './settings.mjs';
import { captureOn, draftFromAnswer, notFromTrack, writeProposal } from './catalog.mjs';
import { logEvent } from './events.mjs';
import { logTime, questionIdSlip } from './tracks.mjs';
import { trackFilesPlan } from './taskEdit.mjs';
import { logClosed } from './reviewItem.mjs';

// The decision rows in the time log (section 7.1 of plans/autonomi-nivaa-utredning.md): one per answer, fail open.
const DROWS = require('./lib/decisionRows.js');

// catalog.captureAnswers (roadmap 0z Z-A): an answer can become a proposed design choice (resolve --keep).
const CAT = require('./lib/catalog.js');

// The intake triage's owner questions (close, keep, rewrite) are acted on in resolve.
const T = require('./lib/queueTriage.js');
// The checkpoint questions of staged plans (PG-4): Adjust and Stop park the rest.
const CP = require('./lib/checkpoint.js');
// SCOPE-ASK-1: a question about a left-out part of approved work; the answer closes its review findings or keeps them open.
const RI = require('./lib/reviewItems.js');
// A QA deviation is a defect after merge: a row in the finding log (lib/findingSources.js).
const FSRC = require('./lib/findingSources.js');
// OWN-APPLY: an option's machine-readable action ({ task, addFiles }) that resolve --by owner applies itself.
const QACT = require('./lib/questionActions.js');
const HOT = require('./lib/hotspots.js');

/** The values of a repeated flag (`--choice A --choice B`): the argument right after each occurrence. */
const repeated = (flag) => a.flatMap((x, i) => (x === flag ? [a[i + 1] ?? ''] : []));

/** RESOLVE-HELP-1: the words that ask for a command's help instead of running it. */
export const HELP_WORDS = ['--help', '-h'];

/** RESOLVE-HELP-1: whether the words as typed ask for help (--help or -h anywhere, even after a flag). Pure. */
export function helpAsked(typed) {
  return (Array.isArray(typed) ? typed : []).some((w) => HELP_WORDS.includes(String(w)));
}

/**
 * RESOLVE-HELP-1: every command in this file starts here. A help request prints the command's usage (usage/<command>.txt)
 * and exits 0 before anything is read or written, so `resolve <id> --help` never closes a question (18.12).
 */
function helpExit(command) {
  if (!helpAsked(process.argv.slice(2))) return;
  const lines = require('./usage/index.js').commandLines(command, CLI);
  console.log(lines ? lines.join('\n') : `${CLI} help ${command}`);
  process.exit(0);
}

/**
 * RESOLVE-HELP-1: a resolve with neither --answer nor --choice would close an open question with no answer. Allowed only
 * when every id already has a resolution (it marks an answered question or a met condition resolved again, the
 * "resolved-blocks" repair that queueDiagnose and resolveWaitsLines print). Returns the refusal, or null. Pure.
 * @param {string[]} typed the command's words
 * @param {{ resolutions?: Record<string, unknown> } | null} queue the queue as it is under the lock
 * @param {string[]} ids the question ids resolve read
 */
export function noAnswerError(typed, queue = null, ids = []) {
  // The exact words, as cmdResolve reads them (a.includes): an `--answer=x` form is no answer there, so none here.
  const words = (Array.isArray(typed) ? typed : []).map(String);
  if (words.includes('--answer') || words.includes('--choice')) return null;
  const res = queue?.resolutions ?? {};
  const open = (Array.isArray(ids) ? ids : []).filter((id) => !Object.hasOwn(res, id));
  if (Array.isArray(ids) && ids.length && !open.length) return null;
  return (
    `Nothing resolved: ${open.length ? `${open.join(', ')} ${open.length === 1 ? 'has' : 'have'} no answer yet; ` : ''}` +
    'give --answer "..." or --choice <n|text>; a resolve with neither would close the question with no answer.'
  );
}

/** RESOLVE-SAID-1: the resolve flags that take a value; their value is never a question id. */
const RESOLVE_VALUE_FLAGS = ['--answer', '--by', '--choice', '--owner-said', '--note'];

/**
 * RESOLVE-SAID-1 (FR-83, FR-87): a positional that cannot be a question id (not registered, not waited on and not of
 * the id shape) is most likely an unquoted rest of a flag's value. Returns the refusal naming that flag (the nearest
 * value flag before it in the words as typed, `--owner-said` included), or null.
 * @param {{ question?: Record<string, unknown>, tasks?: { waiting_on?: string[] }[] }} queue
 * @param {string[]} ids the positionals resolve read as question ids
 * @param {string[]} typed the words as typed (process.argv, before --owner-said is split off)
 * @returns {string | null}
 */
function strayIdError(queue, ids, typed) {
  const q = queue?.question ?? {};
  const waits = new Set((queue?.tasks ?? []).flatMap((o) => (Array.isArray(o?.waiting_on) ? o.waiting_on : [])));
  const stray = ids.find((id) => !Object.hasOwn(q, id) && !waits.has(id) && !L.QUESTION_ID_PATTERN.test(String(id)));
  if (stray == null) return null;
  const at = typed.lastIndexOf(stray);
  const flag = typed.slice(0, at < 0 ? 0 : at).reverse().find((w) => RESOLVE_VALUE_FLAGS.includes(String(w).split('=')[0]));
  const hint = flag
    ? `it looks like the rest of the ${String(flag).split('=')[0]} value: quote the whole value (${String(flag).split('=')[0]} "...")`
    : 'a question id is letters, digits, ".", "_" and "-" (at most 40 characters); quote a flag value that has spaces';
  return `Nothing resolved: ${JSON.stringify(stray)} is not a question id; ${hint}.`;
}

/** FIXCAP-ONCE-1: how long a logged owner line belongs to the call that runs now (as lib/approval/spend.js UNVERIFIED_KEEP_MS). */
const LOGGED_LINE_MS = 10 * 60 * 1000;

/**
 * FIXCAP-ONCE-1: the owner's chat line for an owner call that quoted none, in the form --owner-said stores (with the
 * call's --reading when it has one). The push guard logs the line such a call passed on (spend.js autoSaidRecord); the
 * newest row that `match`es, later than `since` and at most LOGGED_LINE_MS old, is the one. null when there is none: a
 * board or terminal answer. A log that cannot be read, or whose last row is damaged, never stops the call; the text says
 * so and is no plain yes, so such an answer covers its own round only (lib/doneCheck.js answerLasts). The same for an
 * --owner-said with no text.
 * @param {(row: { command?: string, ids: string[] }) => boolean} match
 * @returns {string|null}
 */
export function loggedOwnerLine(match, { since = null, typed = process.argv.slice(2), folder = FOLDER, now = Date.now() } = {}) {
  const { OWNER_SAID_FLAG: flag, AUTO_SAID_FILE, ownerSaidSplit } = require('./lib/approvalAsk.js');
  if (typed.some((x) => x === flag || x.startsWith(`${flag}=`))) return `[${flag} was empty]`;
  const damaged = '[the log of owner lines is damaged]';
  try {
    const file = path.join(folder, AUTO_SAID_FILE);
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (!size) return null;
    const rows = require('./lib/approvalWait.js').readTail(file, 64 * 1024).split('\n').filter((l) => l.trim()).reverse();
    if (!rows.length) return damaged;
    const from = Math.max(now - LOGGED_LINE_MS, Date.parse(since ?? '') || 0);
    for (const [i, text] of rows.entries()) {
      let row = null;
      try {
        row = JSON.parse(text);
      } catch {
        if (i === 0) return damaged; // the newest row may be this call's own
        continue; // error-ignored: an older damaged row is no record
      }
      const when = Date.parse(row?.at);
      if (!Number.isFinite(when) || when <= from || typeof row.said !== 'string' || row.owner_said_unverified) continue;
      if (!match({ command: row.command, ids: Array.isArray(row.ids) ? row.ids : [] })) continue;
      const at = typed.findIndex((x) => x === '--reading' || x.startsWith('--reading='));
      return ownerSaidSplit([`${flag}=${row.said}`, ...(at < 0 ? [] : typed.slice(at, at + 2))]).said;
    }
    return null;
  } catch {
    return damaged; // error-ignored: the answer is stored; it covers its own round only
  }
}

/** Messages from the owner's paired chat user (PLUGIN-INBOX-1). */
const CHAT = () => require('./lib/pluginInbox.js');

/**
 * FIXCAP-APPLY-1: the owner line typed on this call (--owner-said, with its --reading), or null. RAVENSEAT_OWNER_SAID alone
 * does not tell: cli/context.mjs sets it from the flag, and it can also come from the shell that started the command.
 */
export const quotedOwnerLine = (typed = process.argv.slice(2)) => require('./lib/approvalAsk.js').ownerSaidSplit(typed).said;

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/**
 * The line for a question that already had another answer, or null: no answer before, or the same one again.
 * @param {object|null} earlier the resolution before this call  @param {string} answer the one stored now
 */
export function answeredBeforeLine(id, earlier, answer, now = Date.now()) {
  if (earlier?.answer == null || oneLine(earlier.answer) === oneLine(answer)) return null;
  const at = Date.parse(earlier.time ?? '');
  const when = Number.isFinite(at) ? ` ${L.ageText(Math.max(0, now - at))} ago` : '';
  return (
    `ALREADY ANSWERED: ${id} had another answer, by ${earlier.by ?? '?'}${when}: ${JSON.stringify(oneLine(earlier.answer))}. ` +
    `The new answer replaces it; if the first one was right, run ${CLI} resolve ${id} again with it.`
  );
}

/**
 * Leaves only the newest answer to `id` in each mission that has it: the older OWNER_ANSWER and HOOK_ANSWER bonus lines go,
 * and the newest takes the first one's place, since a track answers its bonus lines by place (receiveClaims.js). A task
 * without the new answer keeps what it has, so no mission is left with none. Changes the queue.
 */
export function keepNewestAnswer(queue, id, answer) {
  const about = (b) => ['OWNER_ANSWER', 'HOOK_ANSWER'].some((w) => String(b?.text ?? '').startsWith(`${w} ${id} (`));
  const isNew = (b) => oneLine(b.text.slice(b.text.indexOf('): ') + 3)) === oneLine(answer);
  for (const o of queue?.tasks ?? []) {
    if (!Array.isArray(o.bonus) || ['done', 'cancelled', 'external'].includes(o.status)) continue;
    const mine = o.bonus.filter(about);
    const newest = mine.filter(isNew);
    if (!newest.length || newest.length === mine.length) continue;
    o.bonus = o.bonus.flatMap((b) => (b === mine[0] ? newest : about(b) ? [] : [b]));
  }
}

/** `ravenseat resolve` (the usage is at the top of queue.mjs). */
export function cmdResolve() {
  helpExit('resolve');
  const sp = positional(1, RESOLVE_VALUE_FLAGS);
  if (!sp.length) die('resolve <question> [...] (--answer "..." | --choice <n|text>) [--keep] [--early] [--by "..."]');
  // PARK-MERGE-1B: a --by reserved for the queue's own auto park is refused before anything is resolved, so a Stop,
  // Adjust or Rewrite answer is never stored with its park left out.
  const reservedBy = val('--by') == null ? null : require('./lib/logic/focus.js').reservedByError(val('--by'));
  if (reservedBy) die(`Nothing resolved: ${reservedBy}`);
  // --keep: the answer also becomes a proposed design choice in the main tree's catalog. Checked before anything is
  // resolved, so a refusal (setting off, a track worktree) changes nothing.
  const keep = a.includes('--keep');
  if (keep) {
    captureOn(`${CLI} resolve --keep`);
    notFromTrack('propose (resolve --keep)');
  }
  // With a timestamp (and the answer, when given) in `resolutions`; the ids are in `resolved` as before. --choice picks
  // one of the question's choices (number or text); --answer is then a note after the choice.
  const answer = a.includes('--answer') ? (val('--answer') ?? '') : null;
  const choice = a.includes('--choice') ? (val('--choice') ?? '') : null;
  const r = edit((queue) => {
    const now = new Date().toISOString();
    // OWN-APPLY: the question as it is now, under the same lock as the answer, and whether it had an answer before.
    const before =
      choice != null && sp.length === 1
        ? {
            answered: queue.resolutions?.[sp[0]]?.answer != null,
            q: L.cloneJson(queue.question?.[sp[0]] ?? null),
          }
        : null;
    // --early: answer a checkpoint (PG-4) before its stage is done; without it resolve refuses one that is still hidden.
    const slip = questionIdSlip(queue, sp, a); if (slip) die(slip);
    const stray = strayIdError(queue, sp, process.argv.slice(2)); if (stray) die(stray);
    // RESOLVE-HELP-1: under the lock, so the check reads the resolutions as they are now.
    const bare = noAnswerError(a, queue, sp); if (bare) die(bare);
    // PLUGIN-INBOX-1: a message from the owner's chat never answers twice, runs a held line or gives a protected file.
    const chat = CHAT().chatOf();
    const chatNo = chat && CHAT().chatRefusal(queue, sp, { answer, choice, protectedPaths: autoAcceptContext(queue).protectedPaths });
    if (chatNo) die(chatNo.line, chatNo.code);
    const scopeStop = answer == null && choice == null ? null : scopeNotOwner(queue, sp);
    if (scopeStop) die(scopeStop);
    // RESOLVE-GRANT-APPLY-1 (FR-146): a FILE GRANT registered without --action gets the action its text names, written
    // on the question under this lock, so the grant is applied below and the park rules (autoUnblock) read it too.
    const grantStop = grantPrecheck(queue, sp, choice, before);
    if (grantStop) die(grantStop);
    const earlier = new Map(sp.map((id) => [id, queue.resolutions?.[id] ?? null]));
    const answeredAt = Object.fromEntries(sp.map((id) => [id, earlier.get(id)?.time ?? null]));
    const s = L.resolve(queue, sp, { answer, choice, by: val('--by') ?? null, early: a.includes('--early'), now });
    if (s.error.length) die(`Nothing resolved:\n  ${s.error.join('\n  ')}`);
    const AU = require('./lib/autoUnblock.js');
    // RESOLVE-SAID-1: an owner answer keeps the owner's chat line (--owner-said) on each resolution written now.
    // FIXCAP-ONCE-1: with none quoted, the line the guard logged for that question since it was last answered; it wins
    // over one from the environment that was not typed on this call.
    const quoted = quotedOwnerLine() !== null;
    const said = require('./lib/approvalAsk.js').ownerSaidEntry(val('--by') ?? null);
    const byOwner = AU.isOwnerAnswerBy(val('--by') ?? '');
    for (const id of s.resolved) {
      if (queue.resolutions?.[id]?.time !== now) continue;
      if (chat && byOwner) {
        queue.resolutions[id] = { ...queue.resolutions[id], via: chat };
        continue;
      }
      const line = quoted || !byOwner ? null : loggedOwnerLine((r) => r.ids.includes(id.toLowerCase()), { since: answeredAt[id] });
      if (said.owner_said || line) queue.resolutions[id] = { ...queue.resolutions[id], ...(line ? { owner_said: line } : said) };
    }
    // OWN-APPLY: the picked option's action, before the continue below (AUTO-PARK-3: a grant's park reads whether it applied).
    const action = before ? applyChoiceAction(queue, sp[0], before, choice, now) : null;
    // RESOLVE-GRANT-APPLY-1: never closed as granted while a file of the grant is still not owned (not the owner, in a
    // track, answered before, refused): nothing is stored, and the refusal says why.
    const ungranted = before ? grantMissing(queue, before.q, choice) : null;
    if (ungranted) die(`Nothing resolved: ${action?.line ?? `ACTION ${sp[0]}: not applied.`}\n  ${ungranted}`);
    // AUTO-PARK-3: the answer to a FILE GRANT a parked task waits on: approve marks it for its next round (the resume
    // below), decline keeps it parked with the reason. Before continuePlan, which then leaves both parks alone.
    const picked = before && choice != null ? L.pickChoice(before.q, choice).choice : null;
    // AUD-B3-5 (B11): only the files the action granted (added or already owned) count; a full refusal, an error or an
    // answer that applied nothing is no approval, and the task stays parked (grantAnswer).
    const { granted, applied } = AU.grantResultOf(action?.result);
    const grants = before ? AU.grantAnswer(queue, sp[0], { picked, applied, granted, now }) : [];
    // AUTO-UNBLOCK-1: a task the queue parked while it waited on this answer continues at once, not at the next pulse.
    for (const l of AU.continueLines(AU.continuePlan(queue, { now }), { cli: CLI })) console.log(l);
    // The answer (with a choice: the choice's text and the note) is written into the mission of every task that waits
    // on the question (idempotent).
    const added = L.ownerAnswerBonus(queue, sp, s.answer, now, { by: val('--by') ?? null });
    if (s.answer != null) for (const id of earlier.keys()) keepNewestAnswer(queue, id, s.answer);
    const replaced = s.answer == null ? [] : [...earlier].map(([id, was]) => answeredBeforeLine(id, was, s.answer)).filter(Boolean);
    // An answer to an intake triage question (lib/queueTriage.js): close, keep or rewrite, as the owner chose.
    const triage = s.answer == null ? [] : sp.map((q) => T.ownerChoice(queue, q, s.answer, { by: val('--by') ?? null, now })).filter(Boolean);
    // An answer to a checkpoint (lib/checkpoint.js): Continue lets the rest start, Adjust and Stop park it.
    const checkpoint =
      s.answer == null ? [] : sp.map((q) => CP.ownerChoice(queue, q, s.answer, { by: val('--by') ?? null, now })).filter(Boolean);
    const scope = s.answer == null ? [] : scopeAnswers(queue, sp, s.answer, now);
    // One decision row per answered question, and `category` and `followed` on its resolution (section 7.1). A resolve
    // without an answer (a condition marked met) is no decision. The rows are written after the save, below.
    const rows = s.answer == null ? [] : decisionRowsFor(queue, sp, { answer, choice, now });
    const scratch = Object.fromEntries(grants.map((g) => [g.id, queue.tasks.find((o) => o.id === g.id)?.scratchpad ?? null]));
    return { stored: s.answer, added, replaced, triage, checkpoint, scope, rows, action, grants, scratch, unblocked: s.unblocked ?? [] };
  });
  for (const g of r.grants ?? []) console.log(require('./lib/autoUnblock.js').grantAnswerLine(g, { cli: CLI }));
  for (const g of (r.grants ?? []).filter((x) => x.approved)) grantResume(g.id, r.scratch?.[g.id] ?? null);
  logEvent(r.rows);
  for (const id of r.unblocked ?? []) console.log(`${id}: every question it asked is answered; its block is closed. RESUME: ravenseat resume ${id} --reason context (the answer is in its mission).`);
  if (r.action) {
    console.log(r.action.line);
    if (r.action.added?.length) logTime(r.action.task, 'files-added', QACT.resultLine(sp[0], r.action.result));
  }
  const added = r.added;
  for (const l of r.replaced) console.log(l);
  console.log(
    `Resolved: ${sp.join(', ')}${choice != null ? ` (choice: ${r.stored})` : answer != null ? ' (with answer)' : ''}`,
  );
  if (added.length)
    console.log(
      `The answer is added to the mission (${/^hook:/.test(String(val('--by') ?? '')) ? 'HOOK_ANSWER' : 'OWNER_ANSWER'} bonus) for: ${[...new Set(added.map((x) => x.id))].join(', ')}. ` +
        `If a track is already running: send it with ${require('./lib/clients/index.js').relayWord()}.`,
    );
  for (const t of r.triage) {
    if (t.error) console.log(`Triage ${t.id}: ${t.error}`);
    else if (t.action === 'close') console.log(`Triage ${t.id}: cancelled, as the owner chose (ravenseat undo does not apply; ravenseat set ${t.id} waiting puts it back).`);
    else if (t.action === 'keep') console.log(`Triage ${t.id}: kept; it can start (the next fill).`);
    else if (t.action === 'rewrite')
      console.log(`Triage ${t.id}: parked for a rewrite. Rewrite the mission (ravenseat edit ${t.id} --json '{"mission": "..."}'), then ravenseat continue ${t.id}.`);
    else console.log(`Triage ${t.id}: the answer is not one of the choices; act on it by hand (cancel, edit or continue).`);
  }
  for (const c of r.checkpoint) {
    const list = c.ids.join(', ');
    if (c.error) console.log(`Checkpoint ${c.sp}: ${c.error}`);
    else if (!c.ids.length) console.log(`Checkpoint ${c.sp}: no waiting task holds on it.`);
    else if (c.action === 'continue') console.log(`Checkpoint ${c.sp}: continue; ${list} can start (the next fill).`);
    else if (c.action === 'adjust')
      console.log(`Checkpoint ${c.sp}: parked for a rewrite: ${list}. Rewrite each mission (${CLI} edit <id> --json '{"mission": "..."}'), then ${CLI} continue <id>.`);
    else if (c.action === 'stop')
      console.log(`Checkpoint ${c.sp}: stopped; ${list} parked. Cancel them (${CLI} set <id> cancelled), or ${CLI} continue <id> to go on after all.`);
    else console.log(`Checkpoint ${c.sp}: the answer is not Continue, Adjust or Stop, so ${list} can start; park or cancel them by hand if that was not meant.`);
  }
  for (const c of r.scope) {
    const keys = c.items.map((x) => x.key).join(', ');
    if (!keys) console.log(`${c.id}: no open review finding waits on ${c.question}.`);
    else if (c.action === 'keep') console.log(`${c.id} ${keys} closed with the owner's answer. The merge of ${c.id} waits for ${c.question} no more.`);
    else if (c.action === 'fix') console.log(`${c.id} ${keys} stays open, and the merge waits for a fix round: ${CLI} resume ${c.id} --reason fix`);
    // Only a plain keep ends the hold of the merge (logic/conflicts.js answerHold), so review-item would close it and still hold.
    else
      console.log(
        `${c.id} ${keys} stays open and the merge waits: read the answer. A fix: ${CLI} resume ${c.id} --reason fix. ` +
          `If the owner means keep it as delivered: ${CLI} resolve ${c.question} --choice 1 --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}`,
      );
    if (c.action === 'keep') logClosed(c.task, c.items);
  }
  keepAnswers(sp, { keep, answered: r.stored != null });
}

/**
 * SCOPE-ASK-1: the refusal when somebody other than the owner answers a question about a left-out part of approved work.
 * A stored answer would free the merge, so it stops before anything is stored. null when the resolve may go on.
 */
function scopeNotOwner(queue, sp) {
  const ids = sp.filter((id) => RI.scopeTask(queue, id));
  if (!ids.length || (require('./lib/autoUnblock.js').isOwnerAnswerBy(val('--by') ?? '') && !queueBranchId())) return null;
  return (
    `Nothing resolved: ${ids.join(', ')} asks whether a part of approved work may be left out, so only the owner answers it, outside a track: ` +
    `${CLI} resolve ${ids[0]} --choice <n> --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}`
  );
}

/** SCOPE-ASK-1: what the owner's answer does with the findings (lib/reviewItems.js scopeChoice), logged so `undo` takes it back. */
function scopeAnswers(queue, sp, answer, now) {
  const by = val('--by') ?? null;
  const before = L.cloneJson({ tasks: queue.tasks ?? [], projects: queue.projects ?? {} });
  const out = sp.map((id) => RI.scopeChoice(queue, id, answer, { by, now })).filter(Boolean);
  if (out.some((c) => c.action === 'keep' && c.items.length)) L.logChange(queue, { by, action: 'review-item', changes: L.bulkDiff(before, queue), now });
  return out.map((c) => ({ ...c, task: queue.tasks.find((o) => o.id === c.id) }));
}

/** AUTO-PARK-3: how long the one `resume <id> --reason context` after an approved grant may take. */
const GRANT_RESUME_MS = 2 * 60 * 1000;

/**
 * AUTO-PARK-3: after the owner approved a FILE GRANT for a parked task, the same resolve prepares its next round
 * (`resume <id> --reason context`, which lifts the park and writes the round's prompt), so no hand step is left but
 * starting the agent. A failed resume is one line with the command; the pulse's START GRANT line keeps naming it.
 */
function grantResume(id, scratch) {
  const args = [path.join(HERE, 'ravenseat.mjs'), 'resume', id, '--reason', 'context', ...(scratch ? ['--scratchpad', scratch] : [])];
  const r = spawnSync(process.execPath, args, { cwd: GIT_ROOT, encoding: 'utf8', timeout: GRANT_RESUME_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd();
  if (r.status === 0) {
    console.log(`GRANT RESUME ${id}: its next round is prepared (resume --reason context); the park is lifted.`);
    if (out) console.log(out);
    return;
  }
  const said = out.split(/\r?\n/).filter(Boolean).at(-1) ?? (r.error ? r.error.message : '');
  console.log(
    `START GRANT ${id}: the grant is applied, but its next round was not prepared (resume exit ${r.status ?? '?'}${said ? `: ${cut(said, 200)}` : ''}). ` +
      `Next: ${CLI} resume ${id} --reason context${scratch ? ` --scratchpad ${scratch}` : ''}`,
  );
}

/**
 * RESOLVE-GRANT-APPLY-1 (FR-146): before the answer is stored, under the lock. A FILE GRANT picked with --choice on
 * several ids, or a grant choice whose files cannot be read from the question, is refused (the text); a FILE GRANT
 * registered without --action gets the action its text names (lib/questionActions.js effectiveActions) on the question
 * and on `before`, so applyChoiceAction adds the files in this same call. null when the resolve may go on.
 */
function grantPrecheck(queue, sp, choice, before) {
  if (choice == null) return null;
  // Several ids, one --choice: `before` (and so applyChoiceAction) is read for one id only, so a grant among them, a
  // stored --action one too, would be closed with its files left out. Refused for both on purpose (KS-S61, review of
  // RESOLVE-GRANT-APPLY-1 gap L1); a plain question among them resolves as before once the grant is answered alone.
  if (sp.length > 1) {
    for (const id of sp) {
      const q = queue.question?.[id] ?? null;
      const picked = q ? L.pickChoice(q, choice).choice : null;
      if (picked != null && (QACT.actionFor(q, picked) || QACT.grantWithoutAction(q, picked)))
        return `Nothing resolved: ${id} is a file grant; answer it on its own (${CLI} resolve ${id} --choice ${choice} --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}), so its files are added in the same call.`;
    }
    return null;
  }
  const q = before?.q;
  if (!q) return null;
  const picked = L.pickChoice(q, choice).choice;
  if (picked != null && QACT.grantWithoutAction(q, picked))
    return (
      `Nothing resolved: ${sp[0]} reads as a file grant ("${picked}"), but the task and files in its text cannot be read, so no file would be added. ` +
      `Register its action first (${CLI} question ${sp[0]} --action "<n>=<task>:<files>"), or answer another choice.`
    );
  const stored = queue.question?.[sp[0]];
  const eff = q.actions == null ? QACT.effectiveActions(q) : null;
  if (eff && stored && typeof stored === 'object') {
    q.actions = L.cloneJson(eff);
    stored.actions = L.cloneJson(eff);
  }
  return null;
}

/**
 * RESOLVE-GRANT-APPLY-1: after the action ran, the files of the picked grant its task does not own yet; the reason
 * line when any is missing (the resolve is then refused, so a grant is never closed with its files left out), else null.
 */
function grantMissing(queue, q, choice) {
  const picked = choice == null ? null : L.pickChoice(q, choice).choice;
  const act = picked == null ? null : QACT.actionFor(q, picked);
  if (!act) return null;
  const o = (queue.tasks ?? []).find((t) => t?.id === act.task);
  const owned = new Set(Array.isArray(o?.owned_files) ? o.owned_files : []);
  const missing = act.addFiles.filter((f) => !owned.has(f));
  if (!missing.length) return null;
  return `The file grant stays open: ${missing.join(', ')} is not in ${act.task}'s owned_files, and a grant is never closed with its files left out. Answer --by owner outside a track (the owner's line names the question and the files), or pick another choice.`;
}

/**
 * OWN-APPLY (FR-59): the picked option's action (lib/questionActions.js) applied in the same write as the answer, so
 * the orchestrator never types `edit --add-files --by owner` after an owner answer. Only from the question as it was
 * when the owner answered (`before`, read under this lock), only when it had no answer before (a track cannot add an
 * action to an answered question and have a second resolve apply it), and only for --by owner (or theBoard) outside a
 * track. The task change goes in the changelog (ravenseat undo takes it back). null when the option has no action.
 */
function applyChoiceAction(queue, sp, before, choice, now) {
  const picked = L.pickChoice(before.q, choice).choice;
  const act = QACT.actionFor(before.q, picked);
  if (!act) return null;
  const by = String(val('--by') ?? '').trim();
  const manual = `${CLI} edit ${act.task} --add-files ${act.addFiles.join(',')} --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}`;
  if (before.answered)
    return { line: `ACTION ${sp}: not applied: the question was answered before, so its action is not taken (by hand: ${manual}).` };
  // AUD-B3-5 (B11): --by Owner is the owner too (the guards read --by in any case, as awayMode isOwnerBy does).
  if (!require('./lib/autoUnblock.js').isOwnerAnswerBy(by) || queueBranchId())
    return { line: `ACTION ${sp}: not applied: only an answer --by owner, outside a track, applies "${QACT.actionText(act)}" (by hand: ${manual}).` };
  const hotspots = HOT.hotspotsOf(CONFIG);
  const forQueue = L.cloneJson({ tasks: queue.tasks ?? [], projects: queue.projects ?? {} });
  const result = QACT.applyAction(queue, act, {
    protectedPaths: autoAcceptContext(queue).protectedPaths,
    isHotspot: (p) => HOT.isHotspot(p, hotspots),
    ownershipErrors: (o) => HOT.ownershipErrors(o, hotspots),
    now,
    by: 'owner (answer to ' + sp + ')',
  });
  let entry = null;
  if (result.add.length)
    entry = L.logChange(queue, { by, action: 'resolve-action', changes: L.bulkDiff(forQueue, queue), now });
  const undo = entry ? ` Changelog no. ${entry.nr}; undo: ${CLI} undo` : '';
  return { line: `${QACT.resultLine(sp, result)}${undo}`, task: act.task, added: result.add, result };
}

/**
 * The decision rows for a machine card (approve, QA): one per id, bulk when there are several. Never throws.
 */
function machineRows(queue, ids, { verb, chosen, note = false, by = null }) {
  try {
    const now = new Date().toISOString();
    const surface = DROWS.surfaceOf(process.env);
    const bulk = ids.length > 1;
    return ids.map((id) =>
      DROWS.taskRow({ verb, task: queue.tasks.find((o) => o.id === id) ?? { id }, chosen, note, by, surface, bulk, now }),
    );
  } catch {
    return []; // error-ignored: measurement only
  }
}

/**
 * The decision rows for a resolve (lib/decisionRows.js), and `category` and `followed` on each resolution. Never throws:
 * a failure here costs the measurement, never the answer.
 */
function decisionRowsFor(queue, sp, { answer, choice, now }) {
  try {
    const by = val('--by') ?? null;
    const surface = DROWS.surfaceOf(process.env);
    const bulk = sp.length > 1;
    return sp.map((id) => {
      const q = queue.question?.[id] ?? null;
      const picked = choice != null ? L.pickChoice(q, choice).choice : null;
      const row = DROWS.resolveRow({
        sp: id,
        q,
        chosen: picked ?? answer,
        free: picked == null,
        note: picked != null && !!String(answer ?? '').trim(),
        by,
        surface,
        bulk,
        now,
      });
      const res = queue.resolutions?.[id];
      if (res) {
        res.category = row.category;
        res.followed = row.followed;
      }
      return row;
    });
  } catch {
    return []; // error-ignored: measurement only
  }
}

/**
 * After resolve: with --keep, each answered question becomes a proposed design choice (never accepted; the owner does
 * that). With catalog.captureAnswers suggest and no --keep, a question that reads like a lasting rule gets the line that
 * keeps it. A failed draft is one line: the answer is stored either way.
 */
function keepAnswers(sp, { keep, answered }) {
  const mode = CAT.setupOf(CONFIG).captureAnswers;
  if (!answered) {
    if (keep) console.log('KEEP: nothing to keep: resolve was given no answer.');
    return;
  }
  const queue = read();
  for (const q of sp) {
    if (!keep) {
      const words = [queue.question?.[q]?.text, queue.resolutions?.[q]?.answer].join(' ');
      if (mode === 'suggest' && CAT.looksLasting(words))
        console.log(`KEEP?: the answer to ${q} reads like a lasting rule. To keep it as a proposed design choice: ${CLI} catalog propose --from-answer ${q}`);
      continue;
    }
    try {
      const w = writeProposal(draftFromAnswer(queue, q));
      console.log(
        `KEEP: proposed ${w.id} from the answer to ${q} (${w.file}). Sharpen the invariant and the paths, then ` +
          `${CLI} catalog accept ${w.id} --by owner ${require('./lib/ownedFilesAdd.js').OWNER_SAID}. Commit the file yourself.`,
      );
      for (const e of w.errors) console.log(`  ERROR  ${e}`);
    } catch (e) {
      console.log(`KEEP: the draft for ${q} was not written (${e?.message ?? e}); the answer is stored. ${CLI} catalog propose --from-answer ${q} tries again.`);
    }
  }
}

/** `resolutions --unlogged` without ids: at most this many answers (the newest), each text cut to this many characters. */
const NEWEST = 10;
const SHORT_TEXT = 160;

/**
 * `ravenseat resolutions` (the usage is in usage/resolutions.txt). With ids: only those answers, in full. --unlogged
 * without ids: the newest ones in short form, since the whole list was about 150 kB after two weeks (FR-241); --all, and
 * --json as before, print every row in full.
 */
export function cmdResolutions() {
  helpExit('resolutions');
  if (a.includes('--mark-logged')) {
    const sp = positional(1);
    const r = edit((queue) => {
      const s = L.markLogged(queue, sp);
      if (s.error.length) die(`Nothing marked:\n  ${s.error.join('\n  ')}`);
      return s;
    });
    console.log(`Entered in the decision log: ${r.marked.join(', ')}`);
  } else {
    const queue = read();
    const onlyUnlogged = a.includes('--unlogged');
    Object.assign(queue, require('./lib/queueArchive.js').withArchivedQuestions(queue, FOLDER));
    const ids = [...new Set(positional(1))];
    const found = onlyUnlogged && !ids.length
      ? L.unlogged(queue)
      : Object.entries(queue.resolutions ?? {})
          .map(([sp, x]) => ({ sp, ...x }))
          .filter((x) => !ids.length || ids.includes(x.sp))
          .sort((x, y) => String(x.time).localeCompare(String(y.time)));
    const short = onlyUnlogged && !ids.length && !a.includes('--all') && !a.includes('--json');
    const rows = short ? found.slice(-NEWEST) : found;
    const text = (s) => (short ? cut(String(s).replace(/\s+/g, ' '), SHORT_TEXT) : s);
    for (const id of ids.filter((x) => !found.some((r) => r.sp === x))) {
      console.error(`${id}: no answer with this id in the queue (${CLI} question ${id} also looks in the archive)`);
      process.exitCode = 1;
    }
    if (!rows.length && !ids.length)
      console.log(
        onlyUnlogged ? 'No unlogged resolutions.' : 'No resolutions with a timestamp yet.',
      );
    for (const r of rows) {
      const q = queue.question?.[r.sp];
      const badge = r.answer == null ? 'without answer' : r.logged ? 'logged' : 'NOT LOGGED';
      console.log(`${r.sp}  ${r.time ?? '?'}  by ${r.by ?? '?'}  [${badge}]`);
      if (q?.text) console.log(`  ${q.type ?? 'question'}: ${text(q.text)}`);
      if (!short) for (const line of QACT.choiceActionLines(q, L.choiceLines(q))) console.log(`    ${line}`);
      if (r.answer != null) console.log(`  answer: ${text(r.answer)}`);
      if (q?.source && !short) console.log(`  source: ${q.source}`);
    }
    if (short && rows.length) console.log(`Short form. One answer in full: ${CLI} resolutions <id>`);
    if (found.length > rows.length) console.log(`${found.length - rows.length} older not shown: ${CLI} resolutions --unlogged --all`);
    const toMark = rows.filter((r) => r.answer != null && r.logged !== true);
    if ((onlyUnlogged || ids.length) && toMark.length)
      console.log(
        `\nEnter the answers in the decision log (and the plan the question is in), commit with --trailer "Queue: orchestrator", ` +
          `then: ravenseat resolutions --mark-logged ${toMark.map((r) => r.sp).join(' ')}`,
      );
  }
}

/** `ravenseat question` (the usage is at the top of queue.mjs). */
export function cmdQuestion() {
  helpExit('question');
  const file = val('--file');
  // The card fields (section 6.1 of plans/autonomi-nivaa-utredning.md): the flag and the field it sets.
  const card = [['--category', 'category'], ['--if-yes', 'if_yes'], ['--if-no', 'if_no'], ['--why-now', 'why_now']];
  const [id] = positional(1, ['--file', '--text', '--type', '--recommendation', '--context', '--source', '--choice', '--action', ...card.map((c) => c[0])]);
  const fields = ['--text', '--type', '--recommendation', '--context', '--source', '--choice', '--no-choices', '--action', ...card.map((c) => c[0])].some((f) =>
    a.includes(f),
  );
  if (id && !file && !fields) return showQuestion(id);
  if (file || fields) {
    if (!file && !id)
      die(
        'question <id> --text "..." --category <key> --context "..." --if-yes "..." --if-no "..." --recommendation "..." ' +
          '[--choice "..." (2-4 times) | --no-choices] [--action "<n|choice>=<task>:a,b" ...] [--type ...] [--source "..."]',
      );
    let input;
    // OWN-APPLY: the options' actions (lib/questionActions.js) are kept out of setQuestion and written here.
    const wanted = {};
    if (file) {
      try {
        input = SF.parseJson(fs.readFileSync(file, 'utf8'));
      } catch (e) {
        die(`question: could not read ${file}: ${e.message}`);
      }
      if (input && typeof input === 'object' && !Array.isArray(input))
        for (const [qid, s] of Object.entries(input))
          if (s && typeof s === 'object' && !Array.isArray(s) && Object.hasOwn(s, 'actions')) {
            const { actions, ...rest } = s;
            wanted[qid] = { actions };
            input[qid] = rest;
          }
    } else {
      // Only the fields that are given are passed on; the rest are kept.
      const field = {};
      for (const k of ['text', 'type', 'recommendation', 'context', 'source'])
        if (a.includes(`--${k}`)) field[k] = val(`--${k}`) ?? '';
      for (const [flag, k] of card) if (a.includes(flag)) field[k] = val(flag) ?? '';
      // Each --choice is one answer option (setQuestion checks 2-4, length and duplicates); --no-choices removes them.
      if (a.includes('--choice')) field.choices = repeated('--choice');
      else if (a.includes('--no-choices')) field.choices = null;
      if (a.includes('--action')) wanted[id] = { args: repeated('--action') };
      input = { [id]: field };
    }
    // strict: a new plain question must carry the card (owner question 7); the branch says which track asked.
    const track = queueBranchId();
    // AUTO-MERGE-1 (lib/autoAgreed.js): while merge.autoAgreed is on, a track decides a small technical choice itself.
    const AA = require('./lib/autoAgreed.js');
    for (const [qid, s] of Object.entries(input ?? {})) {
      // A question that carries an owner action (--action: the file grant the owner applies) is the owner's still.
      const category = s && typeof s === 'object' ? s.category : null;
      const why = wanted[qid] ? null : AA.questionRefusal(CONFIG, { track, category });
      if (why) die(`Not registered: ${qid}: ${why}.`);
    }
    const r = edit((queue) => {
      // A track cannot write an action into a question the owner has already answered (OWN-APPLY).
      const late = Object.keys(wanted).filter((qid) => queue.resolutions?.[qid]?.answer != null || (queue.resolved ?? []).includes(qid));
      if (late.length) die(`Nothing changed: ${late.join(', ')} already answered; an action can only be written before the owner answers.`);
      const earlier = Object.fromEntries(Object.keys(input ?? {}).map((qid) => [qid, queue.question?.[qid]?.actions ?? null]));
      const asked = new Set(Object.keys(queue.question ?? {}));
      const s = L.setQuestion(queue, input, undefined, { strict: true, track });
      if (s.error.length) die(`Nothing changed (${s.error.length} error(s)):\n  ${s.error.join('\n  ')}`);
      const bad = writeActions(queue, s.set, earlier, wanted);
      if (bad.length) die(`Nothing changed (${bad.length} error(s)):\n  ${bad.join('\n  ')}`);
      return { ...s, settled: settleTrackGrants(queue, s.set, track, asked) };
    });
    const kept = r.set.filter((qid) => !r.settled.dropped.includes(qid));
    for (const g of r.settled.granted) {
      logTime(g.task, 'files-added', require('./lib/ownedFilesAdd.js').addedRemark(g.add));
      if (g.auto.length) logTime(g.task, AA.FILES_GRANTED_EVENT, `merge.autoAgreed: ${g.auto.map((x) => `${x.path} (${x.reason})`).join(', ')}`);
    }
    if (!r.set.length) console.log('Nothing to set (empty object).');
    else if (kept.length) console.log(`Question set (${kept.length}): ${kept.join(', ')}`);
    for (const line of QACT.settledLines(r.settled)) console.log(line);
    for (const x of r.settled.misplaced) console.log(`NOTE: ${x.path} stays in the question: ${x.reason} (paths are from the repo root).`);
  } else {
    const queue = read();
    const rows = L.questionOverview(queue);
    if (!rows.length) console.log('No owner questions in the queue.');
    for (const r of rows) printQuestionRow(r, queue.question?.[r.sp]);
  }
}

/**
 * CLI-QUESTION-READ-1 (FR-237): `ravenseat question <id> [--json]`: the stored question with its answer, from the queue or
 * its archive. It only reads. A word that is no field stops it, so a mistyped flag is never taken for a lookup.
 * The second argument is for tests.
 */
export function showQuestion(id, { words = a.slice(1), queue = read, folder = FOLDER, say = (t) => console.log(t), stop = die } = {}) {
  const rest = words.filter((x) => x !== id && x !== '--json');
  if (rest.length) return stop(`Nothing changed: ${rest.map((x) => JSON.stringify(x)).join(', ')} is no field of a question (${CLI} help question). ${CLI} question ${id} alone shows it.`);
  const ARCH = require('./lib/queueArchive.js');
  const found = require('./lib/logic/questions.js').lookupQuestion(ARCH.withArchivedQuestions(queue(), folder), id);
  if (!found) {
    const { state, error } = ARCH.load(folder);
    return stop(`Unknown question ${id}${state === 'broken' ? ` in queue.json, and the archive cannot be read: ${error}` : ''}`);
  }
  const { row, stored, resolution } = found;
  if (words.includes('--json')) return say(JSON.stringify({ id, ...stored, resolved: row.resolved, resolution, tasks: row.tasks }, null, 2));
  printQuestionRow(row, stored, say);
  if (stored?.source) say(`  source: ${stored.source}`);
  if (stored?.track) say(`  asked by track: ${stored.track}`);
  if (stored?.added_at) say(`  added: ${stored.added_at}`);
  if (row.resolved) say(`  answer: ${resolution?.answer ?? '(none stored)'} (by ${resolution?.by ?? '?'}, ${resolution?.time ?? '?'})`);
}

/** One question of `ravenseat question` as text: `r` its row (L.questionOverview), `q` the stored question. */
function printQuestionRow(r, q, say = (t) => console.log(t)) {
  const waitingText = `${r.tasks.length} ${r.tasks.length === 1 ? 'task waiting' : 'tasks waiting'}`;
  // A checkpoint whose stage is not done (PG-4) is not shown to the owner yet.
  const status = r.resolved
    ? 'resolved'
    : r.asks_first.length
      ? `open, shown when ${r.asks_first.join(', ')} ${r.asks_first.length === 1 ? 'is' : 'are'} answered; ${waitingText}`
      : r.hidden
        ? `checkpoint, opens when ${r.opens_after.join(', ')} ${r.opens_after.length === 1 ? 'is' : 'are'} done; ${waitingText}`
        : `open, ${waitingText}`;
  say(cut(`${r.sp}  [${r.type}; ${status}]`, WIDTH));
  say(`  ${cut(r.text ?? '(missing text: ravenseat question <id> --text "...")', WIDTH - 2)}`);
  for (const line of QACT.choiceActionLines(q, L.choiceLines(r))) say(`    ${cut(line, WIDTH - 4)}`);
  // AUTO-PARK-3: a FILE GRANT card names its files, why and the recommendation in one line (no dialog here).
  const grant = r.resolved ? null : QACT.grantInfoLine(q);
  if (grant) say(`  ${cut(grant, WIDTH - 2)}`);
  if (r.category !== 'uncategorized') say(`  category: ${r.category}`);
  if (r.recommendation) say(`  ${cut(`recommendation: ${r.recommendation}`, WIDTH - 2)}`);
  else if (r.type === 'question' && !r.resolved) say(`  ${cut(`no recommendation: ${r.no_recommendation_reason ?? 'none was given, so this needs your call'}`, WIDTH - 2)}`);
  if (r.context) say(`  ${cut(`context: ${r.context}`, WIDTH - 2)}`);
  if (r.if_yes) say(`  ${cut(`if you follow the recommendation: ${r.if_yes}`, WIDTH - 2)}`);
  if (r.if_no) say(`  ${cut(`if you choose something else: ${r.if_no}`, WIDTH - 2)}`);
  if (r.choices.length && !r.resolved)
    say(`  answer: ravenseat resolve ${r.sp} --choice <1-${r.choices.length}> [--answer "note"]`);
}

/**
 * GRANT-AUTO-3: a track's own file grants go through the checks of `edit --add-files` (cli/taskEdit.mjs trackFilesPlan)
 * and the grant rules before the owner is asked (QACT.settleGrants), in the edit that registers the questions. Nothing for a question from
 * outside a track, or with merge.autoAgreed off. `misplaced` holds the paths that look like a typo.
 * `asked` holds the question ids that were registered before this command.
 */
function settleTrackGrants(queue, ids, track, asked) {
  if (!track || !require('./lib/autoAgreed.js').on(CONFIG)) return { granted: [], dropped: [], misplaced: [] };
  const hotspots = HOT.hotspotsOf(CONFIG);
  const { protectedPaths } = autoAcceptContext(queue);
  const { grantDecision } = require('./lib/grantDecision.js');
  const misplaced = [];
  const settled = QACT.settleGrants(queue, ids, {
    taskIds: require('./lib/ownedFilesAdd.js').ownTaskIds(`${PREFIX}${track}`, queue.tasks, PREFIX),
    decide: (o, p) => grantDecision(o, p, { tasks: queue.tasks, protectedPaths, config: CONFIG, isHotspot: (x) => HOT.isHotspot(x, hotspots) }),
    plan: (o, files) => {
      const plan = trackFilesPlan(queue, o, files);
      misplaced.push(...plan.misplaced);
      return plan;
    },
    ownershipErrors: (o) => HOT.ownershipErrors(o, hotspots),
    isNew: (qid) => !asked.has(qid),
  });
  return { ...settled, misplaced };
}

/**
 * The options' actions after a setQuestion (OWN-APPLY): an earlier action is kept while its choice still exists,
 * `--action` values are merged over it, and `actions` in a --file replaces it (null removes). Checked against the
 * choices and the queue's tasks (lib/questionActions.js actionsError). Returns the errors; the caller stops on any.
 */
function writeActions(queue, ids, earlier, wanted) {
  const errors = [];
  const taskIds = (queue.tasks ?? []).map((o) => o?.id);
  for (const qid of ids) {
    const q = queue.question?.[qid];
    if (!q) continue;
    const choices = Array.isArray(q.choices) ? q.choices : [];
    const kept = Object.fromEntries(Object.entries(earlier?.[qid] ?? {}).filter(([k]) => choices.includes(k)));
    let next = kept;
    const w = wanted[qid];
    if (w?.args) {
      const p = QACT.actionsFromArgs(w.args, choices, kept);
      if (p.error.length) {
        errors.push(...p.error.map((e) => `${qid}: ${e}`));
        continue;
      }
      next = p.actions;
    } else if (w) next = w.actions ?? {};
    if (!next || (typeof next === 'object' && !Array.isArray(next) && !Object.keys(next).length)) {
      delete q.actions;
      continue;
    }
    const bad = QACT.actionsError(next, choices, { taskIds });
    if (bad.length) errors.push(...bad.map((e) => `${qid}: ${e}`));
    else q.actions = next;
  }
  return errors;
}

/** ROUTE-HELPERS-1: one line per task that names the clients of its own reviews, since they get its code. */
const routeLines = (tasks) => tasks.map((o) => require('./lib/clientRoutes.js').routesLine(o.id, o.client_routes)).filter(Boolean);

/** `ravenseat approve` (the usage is at the top of queue.mjs). */
export function cmdApprove() {
  helpExit('approve');
  const ids = positional(1, ['--by']);
  if (!ids.length) die('approve <id> [...] [--by "<who>"]');
  // PLUGIN-INBOX-1: an approval sent from the owner's chat names the message, and is no approval of protected files.
  const chat = CHAT().chatOf();
  // The name of the chat only stands for an owner approval, so the variable alone never makes one.
  const by = chat && require('./lib/autoUnblock.js').isOwnerAnswerBy(val('--by') ?? '') ? CHAT().whoText(chat) : (val('--by') ?? null);
  const r = edit((queue) => {
    const chatNo = chat && CHAT().approveRefusal(queue, ids, { protectedPaths: autoAcceptContext(queue).protectedPaths });
    if (chatNo) die(chatNo.line, chatNo.code);
    const answer = L.approve(queue, ids);
    // All or nothing: a write error in one id must not approve half the list.
    if (answer.error.length) die(`Nothing approved:\n  ${answer.error.join('\n  ')}`);
    // Who approved (the board and /ravenseat:decide pass --by owner), next to the time in `approved`.
    if (by) for (const o of queue.tasks) if (answer.approved.includes(o.id)) o.approved_by = by;
    return {
      ...answer,
      rows: machineRows(queue, answer.approved, { verb: 'approve', chosen: 'Approve', by }),
      batched: queue.tasks.filter((o) => answer.approved.includes(o.id) && L.isBatched(o)).map((o) => o.id),
      unsized: queue.tasks.filter((o) => answer.approved.includes(o.id) && PR.sizeNotSet(o)).map((o) => o.id),
      routes: routeLines(queue.tasks.filter((o) => answer.approved.includes(o.id))),
    };
  });
  logEvent(r.rows);
  console.log(`Approved (waiting now): ${r.approved.join(', ')}`);
  for (const line of r.routes) console.log(line);
  // An imported issue has no size (lib/githubIssues.js taskFor): say so, with the command that sets one.
  for (const line of PR.sizeHint(r.unsized ?? [], CLI)) console.log(line);
  for (const id of r.batched)
    console.log(`${id} is in the batch queue, so it does not start alone: ravenseat batch packs it, ravenseat edit ${id} --json '{"batched":false}' lets it start by itself.`);
}

/** `ravenseat proposals` (the usage is at the top of queue.mjs). */
export function cmdProposals() {
  helpExit('proposals');
  // ---- Auto-accept of agent proposals by the owner's rules (lib/queueProposals.js) ----
  const [under, arg] = positional(1, ['--classes', '--max-estimate', '--max-value', '--max', '--by']);
  const showRules = (queue) => {
    const rules = autoAcceptRules(queue);
    const ctx = { ...autoAcceptContext(queue), undone: PR.undoneIds(queue) };
    // Every proposal, also those the auto-accept rules would never take.
    const open = (queue.tasks ?? []).filter((o) => o.status === 'proposed');
    if (open.length) {
      console.log(`Proposals waiting (${open.length}; ravenseat approve <id> lets one start, ravenseat set <id> cancelled declines it):`);
      for (const o of open)
        console.log(
          `  ${o.id.padEnd(14)} ${o.added_by ? `from ${o.added_by}  ` : ''}${L.isBatched(o) ? '[batch queue]  ' : ''}` +
            `${PR.sizeNotSet(o) ? `[${PR.SIZE_NOT_SET}]  ` : ''}${o.title ?? ''}`,
        );
      for (const line of routeLines(open)) console.log(line);
    }
    const judged = open.map((o) => ({ id: o.id, ...PR.autoAcceptDecision(o, { ...rules, enabled: true }, ctx) }));
    const fit = judged.filter((x) => x.accept);
    console.log(`Auto-accept of proposals: ${PR.rulesText(rules)}.`);
    console.log(
      `${fit.length} proposal(s) fit the rules now${fit.length ? `: ${fit.map((o) => o.id).join(', ')}` : ''}` +
        (rules.enabled ? ' (accepted at the next orchestrator pulse).' : ' (nothing is accepted while it is off).'),
    );
    // Only while it is on: off, every proposal waits for the owner whatever the reason.
    if (rules.enabled) for (const x of judged.filter((j) => !j.accept)) console.log(`  ${x.id} waits for you: ${x.reason}`);
    console.log(
      'Never D or D+, never with waiting_on, legal/owner labels, a plan entry with open legal points or protected paths.',
    );
  };
  if (!under || (under === 'auto' && !arg && !['--classes', '--max-estimate', '--max-value'].some((f) => a.includes(f)))) {
    showRules(read());
  } else if (under === 'auto') {
    const change = {};
    if (arg) {
      if (arg !== 'on' && arg !== 'off') die('proposals auto [on|off] [--classes K,U] [--max-estimate <min|none>] [--max-value <1-10|none>] [--i-understand --by owner]');
      change.enabled = arg === 'on';
    }
    if (a.includes('--classes')) {
      const v = String(val('--classes') ?? '');
      change.classes = v === 'none' ? [] : v.split(',').map((x) => x.trim()).filter(Boolean);
    }
    for (const [flag, field] of [
      ['--max-estimate', 'maxEstimateMin'],
      ['--max-value', 'maxValue'],
    ])
      if (a.includes(flag)) {
        const v = String(val(flag) ?? '');
        change[field] = v === 'none' || v === 'off' ? null : /^\d+$/.test(v) ? Number(v) : v;
      }
    const error = PR.rulesError(change);
    if (error.length) die(`Nothing changed:\n  ${error.join('\n  ')}`);
    edit((queue) => {
      // Turning auto-accept on weakens a guard: the same rule as `settings set proposals.autoAccept.enabled on`
      // (cli/settings.mjs guardWeakening), checked under the lock against the value now.
      if (change.enabled !== undefined) {
        const g = guardWeakening('proposals.autoAccept.enabled', change.enabled, {
          now: autoAcceptRules(queue).enabled,
          raw: arg,
          confirmWith: `${CLI} proposals auto ${arg}`,
        });
        if (g.weak) logWeakened(g.row, g.now, change.enabled, g.by);
      }
      const own = queue.proposals?.autoAccept ?? {};
      queue.proposals = { ...(queue.proposals ?? {}), autoAccept: { ...own, ...change } };
    });
    showRules(read());
  } else if (under === 'log') {
    const queue = read();
    if (a.includes('--json')) console.log(JSON.stringify(queue.auto_accepted ?? [], null, 2));
    else {
      const lines = PR.logLines(queue, { max: Number(val('--max')) || 50 });
      console.log(lines.length ? lines.join('\n') : 'Nothing has been auto-accepted.');
    }
  } else if (under === 'undo') {
    if (!arg) die('proposals undo <id>');
    edit((queue) => {
      const f = PR.undoAutoAccept(queue, arg);
      if (f) die(`Nothing changed: ${f}.`);
    });
    console.log(`${arg} is back to proposed (ravenseat approve ${arg} approves it by hand). It is never auto-accepted again.`);
  } else {
    die('proposals [auto [on|off] [--classes K,U] [--max-estimate <min|none>] [--max-value <1-10|none>] | log [--json] | undo <id>]');
  }
}

/** `ravenseat qa` (the usage is at the top of queue.mjs). */
export function cmdQa() {
  helpExit('qa');
  // ---- Visual QA: only the owner sets qa ok / qa deviation (qa auto --run closes green auto evidence) ----
  const under = a[1];
  if (!under) {
    const queue = read();
    // Split by evidence (config().qa): what the owner looks at (also entries without evidence) grouped as before, the
    // manual types in one manual round, and the auto types that qa auto --run closes.
    const split = L.qaSplit(queue);
    const groups = split.look;
    const count = groups.reduce(
      (n, p) => n + p.features.reduce((m, f) => m + f.tasks.length, 0),
      0,
    );
    const total = count + split.manual.length + split.auto.length + split.unverified.length;
    if (!total) console.log('The QA list is empty.');
    else console.log(`QA list: ${total} finished task(s) waiting on QA.\n`);
    const ageFor = (o) => (o.done ? `done ${L.ageText(Date.now() - Date.parse(o.done))} ago` : '');
    for (const p of groups) {
      console.log(cut(`${p.pid}${p.title ? `  ${p.title}` : ''}`, WIDTH));
      for (const f of p.features) {
        console.log(`  ${cut(f.feature, WIDTH - 2)}`);
        for (const o of f.tasks) {
          console.log(`    ${o.id.padEnd(12)} ${ageFor(o)} · ${L.evidenceText(o.evidence)}`);
          console.log(`      ${cut(`look for: ${o.title}`, WIDTH - 6)}`);
        }
      }
    }
    if (split.manual.length) {
      console.log(`\nManual round (${split.manual.length}): check them together, by hand.`);
      for (const o of split.manual)
        console.log(`  ${o.id.padEnd(12)} ${cut(L.evidenceText(o.evidence), WIDTH - 15)}`);
    }
    if (split.auto.length) {
      console.log(
        `\nClosed automatically when the command is green (${split.auto.length}): ${CLI} qa auto --run`,
      );
      for (const o of split.auto)
        console.log(`  ${o.id.padEnd(12)} ${cut(L.evidenceText(o.evidence), WIDTH - 15)}`);
    }
    // QA-OFFER-1: auto entries a run could not verify wait here for the owner, with the reason; qa auto skips them.
    if (split.unverified.length) {
      console.log(`\nNot verified automatically, left for manual QA (${split.unverified.length}):`);
      for (const o of split.unverified)
        console.log(
          `  ${o.id.padEnd(12)} ${cut(`${o.qa_auto.reason} (${o.qa_auto.at}) · ${L.evidenceText(o.evidence)}`, WIDTH - 15)}`,
        );
    }
    if (total)
      console.log(
        '\nApprove: ravenseat qa ok <id...> · deviation: ravenseat qa deviation <id> "<what is wrong, and where>"',
      );
  } else if (under === 'evidence') {
    // Sets the evidence on a task by hand (receive otherwise reads it from the EVIDENCE line in track-result.md).
    const [id, spec] = positional(2);
    const qa = L.qaConfig();
    if (!id || !spec)
      die(`qa evidence <id> <type>[=<ref>[,<ref>...]] (type: ${qa.evidenceTypes.join(', ')})`);
    const p = L.parseEvidence(`EVIDENCE ${spec}`);
    if (!p || p.error) die(p?.error ?? 'invalid evidence');
    const r = edit((queue) => {
      const o = queue.tasks.find((x) => x.id === id);
      if (!o) die(`Unknown task ${id}`);
      o.evidence = p.evidence;
      return o;
    });
    console.log(`${id}: evidence ${L.evidenceText(r.evidence)}`);
  } else if (under === 'auto') {
    // QA entries with an auto evidence type (config().qa.autoTypes). Without --run only the list; with --run the
    // configured command (qa.autoCommand) runs from the project root per entry, and the green ones are closed
    // (qa_ok_by "auto"). Red, timed out or without a command: flagged unverified and left for manual QA, with a remark.
    // QA-OFFER-1: an entry a run could not verify (qa_auto.state unverified) waits for manual QA and is skipped here,
    // so it is never rechecked; only --again with its id (or a new merge of the task) runs it again.
    const QAE = require('./lib/logic/evidence.js');
    const chosen = positional(2);
    const run = a.includes('--run');
    const again = a.includes('--again');
    if (again && !chosen.length) die('qa auto --run <id...> --again (name the entries to check again)');
    const split = L.qaSplit(read());
    const pool = again ? [...split.auto, ...split.unverified] : split.auto;
    const candidates = pool.filter((o) => !chosen.length || chosen.includes(o.id));
    const skipped = split.unverified.filter((o) => !again && (!chosen.length || chosen.includes(o.id)));
    if (!candidates.length) console.log('No QA entries with auto evidence are waiting.');
    // A missing qa.autoCommand (null, empty, or none for the type) is the project's setup, not the entry's: nothing runs
    // and nothing is flagged. The run stops only when no entry has a command: with one for some types (an object), those
    // run and each other entry says "not run", so one type without a command never holds back the rest.
    const noTemplate = (o) => !QAE.autoTemplate(o.evidence.type);
    if (run && candidates.length && candidates.every(noTemplate)) die(QAE.noTemplateError(candidates[0].evidence.type));
    const approved = [];
    const left = [];
    const flag = (o, green, reason) =>
      edit((queue) => {
        const u = L.qaAutoOutcome(queue, o.id, green, undefined, undefined, { reason, again });
        if (u.error) die(u.error);
        return u;
      });
    for (const o of candidates) {
      if (!run) {
        console.log(`${o.id.padEnd(12)} ${L.evidenceText(o.evidence)}`);
        continue;
      }
      if (noTemplate(o)) {
        console.log(`${o.id.padEnd(12)} not run (${QAE.noTemplateError(o.evidence.type)})`);
        continue;
      }
      const k = L.evidenceCommand(o);
      if (k.error) {
        flag(o, false, `no command: ${k.error}`);
        left.push(o.id);
        console.log(`${o.id.padEnd(12)} not verified (${k.error}), left for manual QA`);
        continue;
      }
      // The evidence command runs what the track delivered: the same scrubbed environment as the gates (lib/gateEnv.js),
      // and the same budget as a track's own gate run (gates.timeoutSec, null = baseGate.timeoutSec, 900 s), through
      // lib/treeRun.js, which ends the whole process tree at the budget (ARK-1 T3). A run over it is red.
      const budgetSec = Number(CONFIG.gates?.timeoutSec) || Number(CONFIG.baseGate?.timeoutSec) || 900;
      const s = require('./lib/treeRun.js').runBounded(k.command, {
        cwd: GIT_ROOT,
        timeoutMs: budgetSec * 1000,
        spawn: require('./lib/gateEnv.js').trackCodeSpawn(process.env, { storeFile: require('./lib/gateEvidence.js').storeFile(FOLDER), root: GIT_ROOT }),
      });
      const green = s.status === 0 && !s.timedOut;
      const redText = s.timedOut
        ? `timed out after ${budgetSec} s`
        : s.status == null && s.error
          ? `could not start: ${s.error.message ?? s.error}`
          : `exit ${s.status ?? '?'}`;
      flag(o, green, green ? null : redText);
      (green ? approved : left).push(o.id);
      console.log(
        `${o.id.padEnd(12)} ${green ? 'green, QA ok (auto)' : `red (${redText}), left for manual QA`} · ${L.evidenceText(o.evidence)}`,
      );
    }
    if (run && candidates.length) console.log(QAE.qaAutoSummary(approved, left));
    if (skipped.length)
      console.log(
        `Not verified before, left for manual QA (skipped; ${CLI} qa auto --run <id> --again checks one again): ` +
          skipped.map((o) => `${o.id} (${o.qa_auto.reason})`).join(', '),
      );
    if (candidates.length && !run) console.log(`\nRun and close the green ones: ${CLI} qa auto --run [<id...>]`);
  } else if (under === 'ok') {
    const ids = positional(2, ['--by']);
    if (!ids.length) die('qa ok <id> [...] [--by "<who>"]');
    const by = val('--by') ?? null;
    const r = edit((queue) => {
      const s = L.qaOk(queue, ids);
      // All or nothing, like approve.
      if (s.error.length) die(`Nothing changed:\n  ${s.error.join('\n  ')}`);
      // Who said QA ok (qa auto --run sets "auto"; the board and /ravenseat:decide pass --by owner).
      if (by && by !== 'auto') for (const o of queue.tasks) if (s.ok.includes(o.id)) o.qa_ok_by = by;
      // B18: QA on the last done task in a focus step was the step's last rest, so the focus is cleaned in the SAME
      // write (queueLogic.cleanFocus, as receive, set and fill do): a step with nothing left leaves the focus, and a
      // focus with nothing left gets its owner question now, not at the next fill. An error here never stops qa ok.
      autoCleanFocus(queue, `qa ok ${s.ok.join(' ')}`);
      return { ...s, rows: machineRows(queue, s.ok, { verb: 'check', chosen: 'QA ok', by }) };
    });
    logEvent(r.rows);
    console.log(`QA ok: ${r.ok.join(', ')}`);
    focusCleanOut();
  } else if (under === 'deviation') {
    const [id, text] = positional(2, ['--by']);
    if (!id || !text) die('qa deviation <id> "<what is wrong, and where>"');
    const r = edit((queue) => {
      const s = L.qaDeviation(queue, id, text);
      if (s.error) die(s.error);
      // The deviation's text stays out of the row (it can name people); `note` says there was one.
      return { ...s, rows: machineRows(queue, [id], { verb: 'check', chosen: 'Deviation', note: true, by: val('--by') ?? null }) };
    });
    logEvent(r.rows);
    // The ids only: the owner's text can name people or customers, and the fix task's mission already holds it.
    FSRC.record(() => FSRC.qaDeviation({ id, fixId: r.fix.id }));
    console.log(
      `${id}: QA deviation. Fix task ${r.fix.id} is added to the queue (${r.fix.status}, class K, ${r.fix.project ?? L.WITHOUT_PROJECT}${r.fix.feature ? ` / ${r.fix.feature}` : ''}).`,
    );
  } else {
    die(
      'qa [ok <id...> | deviation <id> "<text>" | evidence <id> <type>[=<ref>] | auto [--run] [<id...>] [--again]]',
    );
  }
}
