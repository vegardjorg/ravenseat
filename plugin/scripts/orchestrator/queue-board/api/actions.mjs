// =============================================================
// queue-board/api/actions.mjs: the card and inbox actions and the cloud reads.
//
// POST /api/action: the card and inbox actions (pause, continue, resolve, QA ok, approve, pick, release, the batch
// queue, the cloud actions, the board switches, requeue, flag-stuck, add-files and the GitHub issues row), the cloud reads
// GET /api/cloudPackage and /api/cloud-bundles, and GET /api/issues (the issues the timer fetched, ISSUES-POLL-2).
//
// Moved out of queue-board.mjs unchanged (SPLIT-1). A handler that needs the server takes its context `ctx` first:
// the live paths and caches as getters (demo mode switches them), the data builders and the write plumbing
// (writeTools.mjs). A POST handler also gets `c`, the per-call tools write() builds (no, run, queueNow, info).
// actionRoutes(ctx) binds them, so queue-board.mjs calls them with the old arguments.
//
// Used by: queue-board.mjs (write() and the GET routes).
// Tested in: lib/__tests__/queueBoardServe.test.ts, __tests__/redteam/rt23-board-guard.test.ts, __tests__/approvalLive.test.ts and the other board tests that start the server.
// =============================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { routingLooks } from '../data/routing.mjs';
import { idOrNull, pidOrNull, cleanText } from './writeTools.mjs';

const require = createRequire(import.meta.url);
const CATALOG = require('../../lib/catalog.js');
const CP = require('../../lib/clientPresence.js');
const DEC = require('../../lib/queueDecisions.js');
const GI = require('../../lib/githubIssues.js');
const HW = require('../../lib/hideWindows.cjs');
const KK = require('../../lib/queueConfig.js');
const L = require('../../lib/queueLogic.js');
const OFA = require('../../lib/ownedFilesAdd.js');
const R = require('../../lib/settingsRegistry.js');
const SV = require('../../lib/settingsView.js');

/** The states (lib/clientPresence.js presenceStates) of an agent that can be added: `restart` is one outside the PATH of this board. */
const HERE = ['installed', 'restart'];

/** ROUTE-RESTART-1: a line for each of these agents that is installed, but not as a program that can be started from here. */
function restartInfo(names, states) {
  return names.filter((n) => states[n].state === 'restart').flatMap((n) => {
    const { program, script } = require('../../lib/clients/index.js').clientFor(n).helper;
    const found = require('../../lib/advReview.js').findProgram(program, { script, savedPath: () => states[n].dir ?? null });
    return found ? [] : [require('../../lib/routeTable.js').restartLine(n)];
  });
}

/**
 * Whether each of these agents is installed; nothing known when the look failed, so no agent is added on a guess. One that
 * presenceStates does not look for (Claude) is looked for on the PATH, as the start of a review does.
 */
async function programStates(ctx, names) {
  const onPath = (name) => {
    const { program, script } = require('../../lib/clients/index.js').clientFor(name).helper;
    return require('../../lib/advReview.js').findProgram(program, { script }) ? 'installed' : 'missing';
  };
  try {
    const others = names.filter((n) => !CP.looksFor(n));
    const states = others.length < names.length ? await (ctx.clientStates ?? CP.presenceStates)() : {};
    return { ...states, ...Object.fromEntries(others.map((n) => [n, { state: onPath(n) }])) };
  } catch {
    return {}; // error-ignored: the refusal says that the board could not see it
  }
}

/** What is said of the session's own Claude agent, which a pulse starts; one started outside the session runs already. */
function sessionAgentInfo(AR, folder) {
  try {
    const claude = AR.readState(folder).running?.agents?.claude;
    return claude?.session && !claude.told ? ['The Claude agent starts at the next pulse.'] : [];
  } catch {
    return []; // error-ignored: the review was started; only this line is missing
  }
}

/**
 * ADV-REVIEW-2: the external review from the board. adv-review-now runs the terminal's `xreview now`; it is refused
 * when the state cannot be read. The command decides the rest, as in the terminal: it settles a review that ended or
 * died first, and refuses while an agent is still at work. What it prints after its first line (who was not started, what was left
 * out, where the code went) comes back as `info`. adv-review-agents { agents: [...] } sets who reads the code: one or
 * two, and an agent that is not ready or not installed can stay but not be added. Demo mode refuses both
 * (lib/demoMode.js).
 */
async function advReviewAction(ctx, type, b, { no, run }) {
  const AR = require('../../lib/advReview.js');
  const { agents: now } = AR.settingsOf(KK.config({ fresh: true }));
  if (type === 'adv-review-agents') {
    const names = Array.isArray(b.agents) ? b.agents.map(String) : [];
    const pick = AR.chooseAgents(names);
    if (pick.error || new Set(names).size !== names.length) return no(`Choose one or two agents: ${AR.AGENTS.join(', ')}.`);
    const refused = pick.refused.find((r) => !now.includes(r.name));
    if (refused) return no(`${refused.name} cannot be chosen: ${refused.reason}.`);
    // An agent this session starts itself has no program to look for.
    const added = pick.agents.filter((n) => !now.includes(n) && !pick.session.includes(n));
    const states = added.length ? await programStates(ctx, added) : {};
    const absent = added.find((n) => !HERE.includes(states[n]?.state));
    if (absent) return no(`${absent} cannot be chosen: ${states[absent]?.state === 'missing' ? 'it is not installed' : 'the board could not see if it is installed'}.`);
    const r = await run(['settings', 'set', 'adversarialReview.agents', names.join(',')], `settings set adversarialReview.agents ${names.join(',')}`);
    const info = r.status === 200 ? restartInfo(added, states) : [];
    if (info.length) r.answer.info = [...(r.answer.info ?? []), ...info];
    return r;
  }
  try {
    AR.readState(ctx.FOLDER);
  } catch (e) {
    return no(`Nothing was started: the state of the external review cannot be read (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}).`);
  }
  const r = linesAsInfo(await run(['xreview', 'now'], 'xreview now'));
  if (r.status === 200) r.answer.info.unshift(...sessionAgentInfo(AR, ctx.FOLDER));
  return r;
}

/**
 * The answer of a command that went well, with what it printed after its first line as `info`, which the board shows: for the
 * adversarial review that is who reads the code and which company gets it (also POST /api/setting, api/settings.mjs).
 */
export function linesAsInfo(r) {
  if (r.status === 200) r.answer.info = [...(r.answer.info ?? []), ...String(r.answer.message ?? '').split(/\r?\n/).slice(1).filter(Boolean)];
  return r;
}

/** How `backup on` without --yes ends: what it would do, then the command that does it. A refusal has no such command. */
const BACKUP_ASKS = /\s*Nothing was changed\. To (?:turn it on|make the private repo and turn it on|change it): .* --yes\s*$/;

/**
 * The backup from the board: backup-on { address, create, yes }, backup-hours { hours }, backup-now and backup-off, each the
 * terminal's own `ravenseat backup` command, which holds every rule and refusal. backup-on without `yes` changes nothing:
 * the command's explanation comes back as `explain`. Demo mode refuses them all (lib/demoMode.js).
 */
async function backupAction(type, b, { no, run }) {
  let args = ['backup', type === 'backup-now' ? 'now' : 'off'];
  if (type === 'backup-hours') {
    const hours = typeof b.hours === 'number' || typeof b.hours === 'string' ? String(b.hours).trim() : '';
    if (!hours || hours.length > 20 || hours.startsWith('--')) return no('Write the number of hours between backups.');
    args = ['backup', 'on', '--every', hours, '--yes'];
  }
  if (type === 'backup-on') {
    const address = typeof b.address === 'string' ? b.address.trim() : '';
    if (!address) return no('Write where the backup goes: the address of a private repo, or a folder outside the project.');
    if (address.startsWith('-') || address.length > 2000) return no('This is not the address of a repo or a folder.');
    args = ['backup', 'on', address, ...(b.create === true ? ['--create-private'] : []), ...(b.yes === true ? ['--yes'] : [])];
  }
  const r = await run(args, args.slice(0, 2).join(' '));
  if (r.status === 200) return r;
  const message = String(r.answer.message);
  if (type === 'backup-on' && b.yes !== true && BACKUP_ASKS.test(message))
    return { status: 200, answer: { ok: true, explain: message.replace(BACKUP_ASKS, '').replace(/^backup on copies /, 'This copies ').replace('so --yes also confirms', 'so your yes also confirms') } };
  // writeTools.mjs gaveUpText speaks of a task.
  if (message.startsWith('The board stopped waiting'))
    r.answer.message = 'The backup took longer than the board waits, so it was stopped. A backup that is due is started again by itself and gets the time it needs; or run ravenseat backup now in a terminal.';
  return r;
}

/** POST /api/action. */
function action(ctx, b, c) {
  const { no, queueNow, run } = c;
  const { BRANCH_PATTERN, BRANCH_PREFIX, branchFor, branchInfo, editMany, guard, needsWeakenConfirm, readJson, weakenCheck } = ctx;
  const type = String(b.type ?? '');
  if (type === 'pause' || type === 'continue') {
    const pid = pidOrNull(b.pid);
    if (!pid) return no('invalid project id');
    const v = guard(queueNow(), { type, pid }, {}, b);
    if (v.stop) return v.stop;
    c.info = v.info;
    // --by owner (U2, audit P0-5.2): the changelog entry names the owner, so ravenseat wait sees the action.
    return run(['project', pid, `--${type}`, '--by', 'owner'], `${type} ${pid}`);
  }
  // An answer to an owner question ("Waiting on you"). The answer is required (guard rule 15); the id must exist in
  // the queue (a task waits on it, or it is registered in `question`), so the board never resolves something unknown.
  if (type === 'resolve') {
    const queue = queueNow();
    const sp = String(b.sp ?? '');
    const known =
      L.validQuestionId(sp) &&
      (Object.hasOwn(queue.question ?? {}, sp) ||
        (queue.tasks ?? []).some((o) => (o.waiting_on ?? []).includes(sp)));
    if (!known) return no('unknown question');
    const answer = cleanText(b.answer, 4000);
    // "Keep as design choice" (roadmap 0z Z-A): resolve --keep, only while catalog.captureAnswers is not off (read
    // fresh, as the state is). queue.mjs checks the setting again and writes only a proposed draft.
    const keep = b.keep === true ? ['--keep'] : [];
    if (keep.length && CATALOG.setupOf(KK.config({ fresh: true })).captureAnswers === 'off')
      return no('catalog.captureAnswers is off: the answer is not kept as a design choice');
    // A choice button ({ choice: <1-based number> }): the server checks that the question has that choice, and
    // queue.mjs resolve --choice stores the choice's text (with the free text field as a note, when filled in).
    // `choiceText` is what the owner clicked. When that number is another choice now, the question changed after the card
    // was drawn and nothing is stored. A page from before this field sends only the number.
    if (b.choice != null) {
      const n = Number(b.choice);
      const choices = queue.question?.[sp]?.choices;
      if (b.choiceText != null && choices?.[n - 1] !== b.choiceText)
        return { status: 409, answer: { ok: false, questionChanged: true, message: `${sp}: the question has changed, look again. Nothing was saved.` } };
      if (!Number.isInteger(n) || !Array.isArray(choices) || n < 1 || n > choices.length)
        return no('unknown choice');
      const v = guard(queue, { type, sp, text: choices[n - 1] }, {}, b);
      if (v.stop) return v.stop;
      c.info = v.info;
      return run(
        ['resolve', sp, '--choice', String(n), ...(answer ? ['--answer', answer] : []), ...keep, '--by', 'owner'],
        `resolve ${sp} (choice ${n})`,
      );
    }
    const v = guard(queue, { type, sp, text: answer }, {}, b);
    if (v.stop) return v.stop;
    c.info = v.info;
    return run(['resolve', sp, '--answer', answer, ...keep, '--by', 'owner'], `resolve ${sp}`);
  }
  // QA ok and approve for several at once (queue.mjs takes lists; all or nothing).
  if ((type === 'qa-ok' || type === 'approve') && Array.isArray(b.ids)) {
    const ids = b.ids.map(idOrNull);
    if (!ids.length || ids.length > 500 || ids.some((x) => !x)) return no('invalid id list');
    // --by owner, as resolve: the actor is the same whether the owner answers here or with /ravenseat:decide.
    const args = type === 'qa-ok' ? ['qa', 'ok', ...ids, '--by', 'owner'] : ['approve', ...ids, '--by', 'owner'];
    return run(args, `${type} ${ids.length === 1 ? ids[0] : `${ids.length} tasks`}`);
  }
  // "Started in cloud" for a bundle (the chosen cards) goes in one queue.mjs call (all or nothing).
  if (type === 'cloud-start' && Array.isArray(b.ids)) {
    const ids = b.ids.map(idOrNull);
    if (!ids.length || ids.length > 10 || ids.some((x) => !x)) return no('invalid id list');
    return run(['cloud', 'start', ...ids], `cloud start ${ids.join(' ')}`);
  }
  // The batch queue from the panel. "Add to batch queue" and "Take out of batch queue" go via edit-many (same rules
  // as add/edit, queueLogic.batchedError; all or nothing; the changelog makes them undoable), "Pack" via
  // queue.mjs batch pack (same class, never D+, same owner question). `expect` = the queue's `changed` from the preview:
  // queue.mjs refuses (409) when the queue has changed since.
  if ((type === 'batch-in' || type === 'batch-out') && Array.isArray(b.ids)) {
    const ids = b.ids.map(idOrNull);
    if (!ids.length || ids.length > 500 || ids.some((x) => !x)) return no('invalid id list');
    const expectValue = b.expect == null ? null : String(b.expect);
    if (expectValue != null && !Number.isFinite(Date.parse(expectValue))) return no('invalid expect');
    return editMany(
      { tasks: ids.map((x) => ({ id: x, batched: type === 'batch-in' })) },
      run,
      `${type} ${ids.length === 1 ? ids[0] : `${ids.length} tasks`}`,
      ['--by', 'theBoard', ...(expectValue ? ['--expect-changed', expectValue] : [])],
    );
  }
  if (type === 'batch-pack' && Array.isArray(b.ids)) {
    const ids = b.ids.map(idOrNull);
    const newId = idOrNull(b.new_id);
    if (ids.length < 2 || ids.length > 50 || ids.some((x) => !x))
      return no('invalid id list');
    if (!newId) return no('invalid new id');
    const title = cleanText(b.title, 200);
    return run(
      ['batch', 'pack', ...ids, '--id', newId, ...(title ? ['--title', title] : [])],
      `batch pack ${ids.join(' ')} → ${newId}`,
    );
  }
  // UXD-3: Decide's away pill (Apply approved, Turn off) runs the same away commands as the CLI.
  if (type === 'away-apply') return run(['away', 'apply', '--by', 'theBoard'], 'away apply --by theBoard');
  if (type === 'away-off') return run(['away', 'off', '--by', 'theBoard'], 'away off');
  // The gear's Cloud section: the same commands Claude Code runs. cloud set checks the value.
  if (type === 'cloud-switch') {
    if (typeof b.on !== 'boolean') return no('invalid cloud switch');
    return run(['cloud', b.on ? 'on' : 'off'], `cloud ${b.on ? 'on' : 'off'}`);
  }
  if (type === 'cloud-setting') {
    const key = cleanText(b.key, 40);
    const value = cleanText(String(b.value ?? ''), 40);
    if (!key || !value) return no('invalid cloud setting');
    // The weakening rule, as in /api/setting: collect auto weakens a guard (owner decision 2026-11-12), so it is refused
    // with 422 and the row's texts until the dialog's yes; then the owner's flags go to the CLI, which logs the row.
    // A key or value the registry does not know goes to cloud set unchanged, which refuses it with its own message.
    const row = R.rowFor(`cloud.${key}`);
    const p = row ? SV.parseValue(row, value, {}) : null;
    if (row && p && !('error' in p)) {
      const queue = queueNow();
      const w = weakenCheck(row, p.value, queue, b);
      if (w) return w;
      if (b.confirm === 'weaken' && needsWeakenConfirm(row, p.value, queue))
        return run(['cloud', 'set', key, value, '--i-understand', '--by', 'owner'], `cloud set ${key} ${value} (weakened, confirmed)`);
    }
    return run(['cloud', 'set', key, value], `cloud set ${key} ${value}`);
  }
  // UXD-1: the Review header's Lift merge hold and the drain badge's Resume queue.
  if (type === 'merges-lift') return run(['pause', '--merges', '--off'], 'pause --merges --off');
  if (type === 'queue-resume') return run(['resume'], 'resume (drain lifted)');
  if (type === 'adv-review-now' || type === 'adv-review-agents') return advReviewAction(ctx, type, b, c);
  if (['backup-on', 'backup-hours', 'backup-now', 'backup-off'].includes(type)) return backupAction(type, b, c);
  // ROUTE-ADV-SAVE-1: the other starts of that review, { starts: [...] }, from the Routing tab. The row is a list, which
  // /api/setting refuses; the parser of `settings set` checks the names here, before the command runs.
  if (type === 'adv-review-starts') {
    const key = 'adversarialReview.starts';
    // An empty name would join to nothing, which reads as none and turns every start off.
    if (!Array.isArray(b.starts) || b.starts.some((x) => typeof x !== 'string' || !x.trim())) return no('invalid list of starts');
    const p = SV.parseValue(R.rowFor(key), b.starts.join(',') || 'none');
    if (p.error) return no(p.error);
    const value = p.value.join(',') || 'none';
    return run(['settings', 'set', key, value], `settings set ${key} ${value}`).then(linesAsInfo);
  }
  // ROUTE-BOARD-1: the Routing tab saves with the chat's own command, which holds every rule and says why it refuses.
  if (type === 'route-reset') return run(['route', 'reset'], 'route reset');
  if (type === 'route-set') {
    const words = [b.kind, b.client, ...(b.model == null || b.model === '' ? [] : [b.model])];
    if (!words.every((w) => typeof w === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/@,-]{0,119}$/.test(w))) return no('invalid choice: use letters, digits and . _ : / @ - only');
    return run(['route', ...words], `route ${words.join(' ')}`);
  }
  // ISSUES-POLL-2: the GitHub issues row in Waiting on you runs the same commands as the terminal (cli/issues.mjs):
  // import proposes (nothing starts), dismiss and later only mark the poll file.
  if (type === 'issues-import' || type === 'issues-dismiss' || type === 'issues-later') {
    const numbers = issueNumbers(b.numbers);
    if (!numbers) return no('invalid issue numbers');
    if (type !== 'issues-import') {
      const sub = type === 'issues-dismiss' ? 'dismiss' : 'later';
      return run(['issues', sub, ...numbers.map(String)], `issues ${sub} ${numbers.map((n) => `#${n}`).join(' ')}`);
    }
    const as = String(b.as ?? 'plan');
    if (as !== 'plan' && as !== 'task') return no('import as plan or task');
    return run(['issues', 'import', ...numbers.map(String), '--as', as], `issues import ${numbers.map((n) => `#${n}`).join(' ')} as ${as}`);
  }
  const id = idOrNull(b.id);
  if (!id) return no('invalid id');
  if (type === 'decide-seen') return run(['decide', '--seen', id, '--by', 'owner'], 'decide --seen ' + id);
  // "Started in cloud", "Completed in cloud" and "Cancel cloud" go via queue.mjs cloud … (the suitability, the git check of
  // the branch and the limit on cloud sessions are there).
  if (type === 'cloud-start') {
    const execution = cleanText(b.execution, 300);
    if (execution && /\s/.test(execution)) return no('the link or session id cannot contain whitespace');
    return run(
      ['cloud', 'start', id, ...(execution ? ['--run', execution] : [])],
      `cloud start ${id}`,
    );
  }
  if (type === 'cloud-done') {
    const branch = cleanText(b.branch, 100);
    if (branch && (!BRANCH_PATTERN.test(branch) || branch.includes('..'))) return no('invalid branch name');
    return run(['cloud', 'done', id, ...(branch ? ['--branch', branch] : [])], `cloud done ${id}`);
  }
  if (type === 'cloud-cancel') return run(['cloud', 'cancel', id], `cloud cancel ${id}`);
  // "Flag for the orchestrator" on stuck work in the Decisions view: a blocker reason (ravenseat block <id> other) with a
  // fixed note, the same command /ravenseat:decide runs (lib/queueDecisions.js cliArgs). Never over an open blocker.
  // U2 (audit P0-5.1): every requeue card is for a running task. A card that is out of date (the track delivered or was
  // merged since) must not set a task in review or done back to waiting and orphan its branch: refused (409) here, and
  // set --expect-status checks it again under the queue lock.
  if (type === 'requeue') {
    const o = (queueNow().tasks ?? []).find((x) => x.id === id);
    if (!o) return no(`unknown task ${id}`);
    if (o.status !== 'running')
      return { status: 409, answer: { ok: false, message: `${id} is ${o.status} now, not running: the card was out of date and nothing was changed. Reload.` } };
    return run(['set', id, 'waiting', '--expect-status', 'running'], `set ${id} waiting (started without an agent)`);
  }
  if (type === 'flag-stuck') {
    const o = (queueNow().tasks ?? []).find((x) => x.id === id);
    if (!o) return no(`unknown task ${id}`);
    if (L.openBlockOf(o)) return no(`${id} already has an open blocker (${L.openBlockOf(o).code})`);
    return run(['block', id, 'other', '--note', DEC.FLAG_NOTE], `block ${id} other (flagged stuck)`);
  }
  // OF-2: "Approve" on a Decisions card for a delivery that changes protected paths it does not own (receive's OWNER
  // line). Adds exactly the listed files, never replaces the list (cli/taskEdit.mjs addFilesEdit checks the rest: a
  // file another active task owns, a hotspot, a path that does not exist).
  if (type === 'add-files') {
    if (!(queueNow().tasks ?? []).some((x) => x.id === id)) return no(`unknown task ${id}`);
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > 50 || b.files.some((f) => typeof f !== 'string'))
      return no('invalid file list');
    const files = OFA.splitFiles(b.files.join(','));
    if (files.length !== b.files.length) return no('invalid file list');
    const bad = files.find((f) => OFA.pathError(f));
    if (bad) return no(`invalid path ${bad}: ${OFA.pathError(bad)}`);
    return run(['edit', id, '--add-files', files.join(','), '--by', 'theBoard'], `edit ${id} --add-files (${files.length})`);
  }
  // The context the guard rules need: the orchestrator cursor (pick) and commits on the branch (release).
  const queue = queueNow();
  const o = (queue.tasks ?? []).find((x) => x.id === id);
  const context = {};
  if (type === 'pick') context.orchestrator = L.orchestratorStatus(readJson(ctx.CURSOR));
  if (type === 'release' && o) {
    const branch = branchFor(o);
    context.branches = { [branch]: branchInfo(branch) };
    context.branchPrefix = BRANCH_PREFIX;
  }
  const v = guard(queue, { type, id, text: b.text }, context, b);
  if (v.stop) return v.stop;
  c.info = v.info;
  if (type === 'pick') {
    const by = cleanText(b.by, 60);
    if (!by) return no('write who is picking');
    return run(['pick', id, '--by', by], `pick ${id}`);
  }
  if (type === 'release') return run(['release', id], `release ${id}`);
  if (type === 'qa-ok') return run(['qa', 'ok', id, '--by', 'owner'], `qa ok ${id}`);
  if (type === 'approve') return run(['approve', id, '--by', 'owner'], `approve ${id}`);
  // UXD-1: the panel's review hold, Unhold and Clear block. A secret-found block is closed only in the terminal.
  if (type === 'review-hold') return run(['park', id, '--by', 'theBoard'], 'park ' + id + ' (review hold)');
  if (type === 'review-continue') return run(['continue', id, '--by', 'theBoard'], 'continue ' + id + ' (review hold)');
  if (type === 'unhold') return run(['edit', id, '--unhold', '--by', 'theBoard'], 'edit ' + id + ' --unhold');
  if (type === 'unblock') return L.openBlockOf(o)?.code === 'secret-found' ? no('a secret-found block is closed in the terminal (ravenseat unblock), never from the board') : run(['unblock', id], 'unblock ' + id);
  if (type === 'track-answer') {
    const text = cleanText(b.text, 2000);
    if (!text) return no('write your answer');
    return run(['resume', id, '--reason', 'context', '--answer', text, '--by', 'owner'], `resume ${id} with the owner's answer`);
  }
  if (type === 'qa-deviation') {
    const text = cleanText(b.text, 2000);
    if (!text) return no('write what is wrong, and where');
    return run(['qa', 'deviation', id, text, '--by', 'owner'], `qa deviation ${id}`);
  }
  return no(`unknown action ${type}`);
}

// The cloud package ("Copy cloud package"), made by queue.mjs cloud-package (which refuses when the task is not suitable).
// Several ids (?id=A&id=B) = a bundle in one cloud session; the cap (4 tasks, about 120 min) is enforced by queue.mjs.
async function getCloudPackage(ctx, req, res, url) {
  const { json, queueMjs } = ctx;
  const ids = url.searchParams.getAll('id').map(idOrNull);
  if (!ids.length || ids.length > 10 || ids.some((x) => !x))
    return json(res, 400, { ok: false, message: 'invalid id' });
  const r = await queueMjs(['cloud-package', ...ids]);
  if (!r.ok) return json(res, 409, { ok: false, message: r.error || 'ravenseat cloud-package failed' });
  return json(res, 200, { ok: true, text: r.out });
}

// The "Cloud" view: proposed bundles with a ready cloud start command (= `queue.mjs cloud-bundles --json`).
async function getCloudBundles(ctx, req, res) {
  const { json, queueMjs } = ctx;
  const r = await queueMjs(['cloud-bundles', '--json']);
  if (!r.ok)
    return json(res, 500, { ok: false, message: r.error || 'ravenseat cloud-bundles failed' });
  try {
    return json(res, 200, { ok: true, data: JSON.parse(r.out) });
  } catch {
    return json(res, 500, { ok: false, message: 'invalid response from ravenseat cloud-bundles' });
  }
}

// ---- GitHub issues in Waiting on you (ISSUES-POLL-2) -------------------------------------------------------------------
// GET /api/issues: the issues the timer fetched (issues.poll, the poll file issues/poll.json under the data folder) that
// are not handled yet, for the one row in Decisions' head. Information only: never counted as waiting. The board never
// calls gh itself: when a fetch is due it starts the same detached `issues poll --if-due --quiet` the pulse starts.

/** At most this many issue numbers in one action. */
const ISSUE_NUMBERS_MAX = 100;
/** At most this many issues in the panel's answer (the rest is counted). */
const PANEL_MAX = 50;
/** A kicked fetch counts as running this long, so the board's polls start one fetch (as cli/issues.mjs KICK_HOLD_MS). */
const KICK_HOLD_MS = 60_000;
let lastKick = 0;

/** A list of positive whole issue numbers (1 to ISSUE_NUMBERS_MAX, no repeats), or null. */
export function issueNumbers(v) {
  if (!Array.isArray(v) || !v.length || v.length > ISSUE_NUMBERS_MAX) return null;
  const out = [];
  for (const x of v) {
    const n = typeof x === 'number' ? x : /^\d{1,9}$/.test(String(x)) ? Number(x) : NaN;
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/**
 * The panel's answer from the poll store and issues.poll (pure): off = { enabled: false } and nothing else. On: the
 * new count and its line, and the issues to go through (lib/githubIssues.js reviewIssues), each marked new or not.
 */
export function issuesPanel(store, setup, cli = 'ravenseat') {
  if (!setup?.enabled) return { enabled: false, count: 0, line: null, issues: [], more: 0 };
  const fresh = new Set(GI.newIssues(store).map((x) => x.number));
  const list = GI.reviewIssues(store);
  const issues = list.slice(0, PANEL_MAX).map((x) => ({
    number: x.number,
    title: String(x.title ?? ''),
    labels: Array.isArray(x.labels) ? x.labels.map(String) : [],
    author: x.author ?? null,
    url: typeof x.url === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.][A-Za-z0-9_.-]*\/issues\/\d+$/.test(x.url) ? x.url : null,
    new: fresh.has(x.number),
  }));
  return {
    enabled: true,
    repo: store?.repo ?? null,
    fetchedAt: store?.fetchedAt ?? null,
    count: fresh.size,
    line: GI.newCountLine(store, cli),
    issues,
    more: Math.max(0, list.length - issues.length),
  };
}

/** Starts `queue.mjs issues poll --if-due --quiet` detached (argv, no shell, hidden window, gh prompts off). Never throws. */
function kickPoll(ctx) {
  try {
    const child = spawn(process.execPath, [ctx.QUEUE_MJS, 'issues', 'poll', '--if-due', '--quiet'], HW.hiddenStart({
      cwd: ctx.ROOT,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ...GI.POLL_ENV, QUEUE_WAIT: 'off', RAVENSEAT_SURFACE: 'board' },
    }));
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** GET /api/issues. A missing or broken poll file is an empty list (the timer rebuilds it). The demo shows none. */
async function getIssues(ctx, req, res) {
  const { json } = ctx;
  if (ctx.demoOn) return json(res, 200, { ok: true, ...issuesPanel(null, null) });
  let setup;
  try {
    setup = GI.pollSetup(KK.config({ fresh: true }));
  } catch {
    setup = null;
  }
  if (!setup?.enabled) return json(res, 200, { ok: true, ...issuesPanel(null, null) });
  let store;
  try {
    store = GI.parseStore(fs.readFileSync(path.join(ctx.FOLDER, GI.BODY_DIR, GI.POLL_FILE), 'utf8'));
  } catch {
    store = GI.emptyStore();
  }
  const now = Date.now();
  const kickedAt = Date.parse(store.kickedAt ?? '');
  const held = now - lastKick < KICK_HOLD_MS || (Number.isFinite(kickedAt) && now - kickedAt < KICK_HOLD_MS);
  if (!held && GI.pollDue(store, now, setup) && kickPoll(ctx)) lastKick = now;
  return json(res, 200, { ok: true, ...issuesPanel(store, setup) });
}

/** GET /api/routing: why a client cannot be chosen now, per kind of work, and the models each one takes (data/routing.mjs). */
async function getRouting(ctx, req, res) {
  return ctx.json(res, 200, { ok: true, ...(await routingLooks(ctx.routingDeps)) });
}

/** The handlers bound to the server's context (queue-board.mjs builds ctx once and calls them with the old arguments). */
export function actionRoutes(ctx) {
  return {
    action: (...args) => action(ctx, ...args),
    getCloudPackage: (...args) => getCloudPackage(ctx, ...args),
    getCloudBundles: (...args) => getCloudBundles(ctx, ...args),
    getIssues: (...args) => getIssues(ctx, ...args),
    getRouting: (...args) => getRouting(ctx, ...args),
  };
}
