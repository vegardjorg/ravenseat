// =============================================================
// queue-board/api/planEdits.mjs: the Plans room row edits.
//
// The Plans room row edits: POST /api/plan-capture ("+ New plan"), /api/plan-proposal (accept, decline, merge on an
// Inbox row), /api/plan-bulk (multi select and change in the row), /api/plan-undo, /api/lawyerPackage and
// /api/plan-to-task ("Add to queue" on a plan entry, PC-3: a PROPOSED task through `ravenseat add --plan`).
//
// Moved out of queue-board.mjs unchanged (SPLIT-1). A handler that needs the server takes its context `ctx` first:
// the live paths and caches as getters (demo mode switches them), the data builders and the write plumbing
// (writeTools.mjs). A POST handler also gets `c`, the per-call tools write() builds (no, run, queueNow, info).
// planEditRoutes(ctx) binds them, so queue-board.mjs calls them with the old arguments.
//
// Used by: queue-board.mjs (write()).
// Tested in: lib/__tests__/boardUiPlans.test.ts, queuePlanWork.test.ts and queueBoardPlanToTask.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { errorText } from './writeTools.mjs';
import { planWriteAnswer, expectValid } from './plans.mjs';

const require = createRequire(import.meta.url);
const INBOX = require('../../lib/planInbox.js');
const P = require('../../lib/queuePlan.js');
const PRIVACY = require('../../lib/queuePlanView.js');
const PROPOSALS = require('../../lib/planProposal.js');
const QARCH = require('../../lib/queueArchive.js');
const { clientValue } = require('../../lib/queueTaskEdit.js');

// ---- Quick capture ("+ New plan", P6 of the Plans rework) ----------------------------------------------------
// POST /api/plan-capture { title, text? }. Saved at once, without a preview: a capture only adds an entry to the Inbox
// (lib/planInbox.js), and the answer's `log` is what "Undo" sends to POST /api/plan-undo { nr }. The write goes via
// queue.mjs plan capture (same lock, changelog and undo), with the text in a temporary file so it never goes on a
// command line. The same title again while it waits in the Inbox writes nothing (`duplicate`). No --expect-changed:
// adding never conflicts with a change made meanwhile, and the CLI picks a free id under the lock; a refusal still
// comes back as 409 (planWriteAnswer). Off with features.plans.
async function planCapture(ctx, b) {
  const { FEATURES, queueJson, tmpDir } = ctx;
  const no = (message, status = 400) => ({ status, answer: { ok: false, message } });
  if (!FEATURES.plans) return no('Quick capture is off (features.plans in queue.config.json).', 403);
  const c = INBOX.captureInput(b);
  if (c.error.length) return no(c.error.join('\n'));
  const tmp = path.join(tmpDir(), `queue-board-${process.pid}-${crypto.randomUUID()}.json`);
  fs.writeFileSync(tmp, JSON.stringify({ title: c.title, text: c.text }));
  try {
    const r = await queueJson(['plan', 'capture', '--file', tmp, '--json', '--by', 'theBoard']);
    const id = r.data?.entry?.id ?? null;
    const dup = r.data?.duplicate ?? null;
    const out = planWriteAnswer(
      r,
      `plan capture ${id ?? ''}`.trim(),
      dup ? `Already in the inbox as ${dup}.` : 'Added to the inbox. Claude sorts it the next time plans are worked on.',
    );
    if (out.answer.ok) Object.assign(out.answer, { id, duplicate: dup });
    return out;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// ---- Confirming Claude's proposals (P7 of the Plans rework) ------------------------------------------------------
// POST /api/plan-proposal { action: accept|decline|merge, id, edits?, reason?, to?, expect }. The owner's click on an
// Inbox row: lib/planProposal.js boardCall checks the body and gives the call (queue.mjs plan accept|decline|merge with
// --set-by owner and --by theBoard, so nothing is applied without the owner's click). Saved at once (one changelog
// entry; the answer's `log` is what Undo sends to POST /api/plan-undo), with --expect-changed from the register the
// owner looked at, so a session that changed it meanwhile gives 409 with outdated: true (planWriteAnswer). The edits
// and the reason go in a temporary file, never on a command line. Off with features.plans.
async function planProposal(ctx, b) {
  const { FEATURES, queueJson, tmpDir } = ctx;
  const no = (message, status = 400) => ({ status, answer: { ok: false, message } });
  if (!FEATURES.plans) return no('The Inbox is off (features.plans in queue.config.json).', 403);
  const c = PROPOSALS.boardCall(b);
  if (c.error.length) return no(c.error.join('\n'));
  const tmp = c.file ? path.join(tmpDir(), `queue-board-${process.pid}-${crypto.randomUUID()}.json`) : null;
  if (tmp) fs.writeFileSync(tmp, JSON.stringify(c.file));
  const done = {
    accept: `Accepted: ${c.id} has left the inbox.`,
    decline: `Declined: ${c.id} is dropped.`,
    merge: `Merged ${c.id} into ${b.to}.`,
  };
  try {
    const r = await queueJson(c.args(tmp));
    const out = planWriteAnswer(r, `plan ${c.action} ${c.id}`, done[c.action]);
    // there is no preview here: the owner looked at the row, so the 409 says that
    if (out.answer.outdated)
      out.answer.message = 'The plan register has changed since you looked. The board shows it again; check the row and try once more.';
    return out;
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true });
  }
}

// ---- Multi select and change in the row -----------------------------------------------------------
// POST /api/plan-bulk { action, ids, priority?, category?, reason?, project?, maturity?, to?, dry, expect }.
// The calls are made and checked by queuePlanView.planBulkCall (always queue.mjs, with the owner option and --by theBoard). dry =
// preview (--dry on every call). Otherwise the calls are written one after the other with --expect-changed from
// the preview (and then from the previous call); if one fails, the written ones are undone newest first (`plan undo --nr`), so
// the save becomes all or nothing. The response has the changelog numbers (`log`), which POST /api/plan-undo { nr } undoes.
async function planBulk(ctx, b) {
  const { queueJson } = ctx;
  const no = (message) => ({ status: 400, answer: { ok: false, message } });
  const { error, call } = PRIVACY.planBulkCall(b);
  if (error.length) return no(error.join('\n'));
  if (!expectValid(b.expect)) return no('invalid expect');
  const what = `plan ${b.action} (theBoard, ${call.length} call)`;
  const log = (ok) => console.log(`${new Date().toLocaleTimeString('en-GB')} ${what}: ${ok}`);
  if (b.dry === true) {
    const changes = [];
    const warnings = [];
    const errorOut = [];
    let changed = null;
    for (const args of call) {
      const r = await queueJson([...args, '--dry']);
      if (r.data?.ok === true) {
        changes.push(...(r.data.changes ?? []));
        warnings.push(...(r.data.warnings ?? []));
        if (changed == null) changed = r.data.changed ?? null;
      } else errorOut.push(errorText(r, `queue.mjs ${args[1]} failed`));
    }
    return {
      status: 200,
      answer: {
        ok: true,
        dry: true,
        changed,
        changes,
        warnings,
        error: errorOut,
        can: !errorOut.length,
      },
    };
  }
  const written = [];
  let version = b.expect == null ? null : String(b.expect);
  for (const args of call) {
    const r = await queueJson([...args, ...(version ? ['--expect-changed', version] : [])]);
    if (r.ok && r.data?.ok === true) {
      if (r.data.log != null) written.push(r.data.log);
      version = r.data.changed ?? version;
      continue;
    }
    const outdated = r.code === 6 || r.data?.outdated === true;
    const notUndone = [];
    for (const nr of [...written].reverse()) {
      const a = await queueJson(['plan', 'undo', '--nr', String(nr), '--json', '--by', 'theBoard']);
      if (!(a.ok && a.data?.ok === true)) {
        notUndone.push(nr);
        break;
      }
    }
    log(`failed${written.length ? `, undone ${written.length - notUndone.length}` : ''}`);
    // The Inbox's bulk Drop (plans/triage.js, from: 'inbox') writes without a preview, so its words name none.
    const reason = outdated
      ? b.from === 'inbox'
        ? 'The plans changed. Check your selection and try again.'
        : 'The plan register has changed since the preview. Review and preview again.'
      : errorText(r, `queue.mjs ${args[1]} failed`);
    return {
      status: 409,
      answer: {
        ok: false,
        outdated,
        message: notUndone.length
          ? `${reason}\nSomething was saved and could not be undone automatically (changelog no. ${written.join(', ')}). Use ravenseat plan undo.`
          : reason,
      },
    };
  }
  log('ok');
  return {
    status: 200,
    answer: {
      ok: true,
      log: written,
      message: `Saved: ${PRIVACY.bulkText(b, { projects: ctx.planCache?.data?.projects ?? {} })}.`,
    },
  };
}

async function planUndo(ctx, b) {
  const { queueJson } = ctx;
  const { error, call } = PRIVACY.undoCall(b.nr);
  if (error.length) return { status: 400, answer: { ok: false, message: error.join('\n') } };
  let undone = 0;
  for (const args of call) {
    const r = await queueJson(args);
    if (!(r.ok && r.data?.ok === true)) {
      console.log(
        `${new Date().toLocaleTimeString('en-GB')} plan undo (board): failed after ${undone}`,
      );
      return {
        status: 409,
        answer: {
          ok: false,
          undone,
          message: `${errorText(r, 'ravenseat plan undo failed')}${undone ? ` (${undone} of ${call.length} are undone)` : ''}`,
        },
      };
    }
    undone += 1;
  }
  console.log(`${new Date().toLocaleTimeString('en-GB')} plan undo (board): ${undone}`);
  return {
    status: 200,
    answer: {
      ok: true,
      undone,
      message: `Undone (${undone === 1 ? 'one change' : `${undone} changes`}).`,
    },
  };
}

// The lawyer package. dry = preview (the text, and whether the file already exists); otherwise the draft is written
// atomically to the path queuePlan.lawyerPackage gives (relative to the main tree). A file that exists with other content
// is replaced only with `replace: true`. The file is a draft from the plan register: nothing is sent anywhere, and
// the plan register does not change (it is written only via queue.mjs).
function lawyerPackageWrite(ctx, b) {
  if (typeof P.lawyerPackage !== 'function')
    return { status: 404, answer: { ok: false, message: 'The lawyer package does not exist in this version.' } };
  const reg = fs.existsSync(ctx.PLAN_FILE)
    ? P.normalize(JSON.parse(fs.readFileSync(ctx.PLAN_FILE, 'utf8')))
    : P.emptyRegister();
  const queue = fs.existsSync(ctx.FILE) ? QARCH.withArchive(JSON.parse(fs.readFileSync(ctx.FILE, 'utf8')), ctx.FOLDER) : {};
  const pk = P.lawyerPackage(reg, queue, { now: new Date() });
  const file = path.join(ctx.SOURCE_ROOT, ...pk.path.split('/'));
  const folder = path.dirname(file);
  // Path guard: the path must lie inside the main tree, and neither the folder nor the file can be a symlink (then the write could
  // end up somewhere else).
  if (!path.resolve(file).startsWith(path.resolve(ctx.SOURCE_ROOT) + path.sep))
    return { status: 400, answer: { ok: false, message: `${pk.path}: outside the project.` } };
  for (const x of [folder, file])
    if (fs.existsSync(x) && fs.lstatSync(x).isSymbolicLink())
      return {
        status: 400,
        answer: { ok: false, message: `${pk.path}: symlinks are not written to.` },
      };
  const exists = fs.existsSync(file);
  const equal = exists && fs.readFileSync(file, 'utf8') === pk.text;
  if (b.dry === true)
    return {
      status: 200,
      answer: {
        ok: true,
        dry: true,
        path: pk.path,
        text: pk.text,
        points: pk.points,
        exists,
        equal,
      },
    };
  if (exists && !equal && b.replace !== true)
    return {
      status: 409,
      answer: {
        ok: false,
        confirm: true,
        message: `${pk.path} already exists with other content (maybe edited by hand). Replace it?`,
      },
    };
  fs.mkdirSync(folder, { recursive: true });
  require('../../lib/store/fileBackend.js').writeText(file, pk.text, { mkdir: false });
  const n = pk.points.length;
  console.log(`${new Date().toLocaleTimeString('en-GB')} lawyerPackage ${pk.path}: ${n} points`);
  return {
    status: 200,
    answer: {
      ok: true,
      path: pk.path,
      points: pk.points,
      message: `The lawyer package is saved in ${pk.path} (${n} ${n === 1 ? 'point' : 'points'}). It has not been sent.`,
    },
  };
}

// ---- "Add to queue" on a plan entry (PC-3, owner 10.12) ---------------------------------------------------------
// POST /api/plan-to-task { plan, form: { id, title, class, domain, mission, files }, dry, expect }. The form in the
// entry's Documents tab and on a cleanup row's "Add as task" (plans/read.js). The task is always a PROPOSAL: the call is
// `ravenseat add --file <tmp> --plan <id> --proposed --answer-json --by theBoard` (cli/tasks.mjs), so it waits for the
// owner's approve like a track's proposal, and the plan entry becomes in-queue through the link. dry = preview
// (`add --dry`: every check under the lock, nothing written); otherwise --expect-changed with the queue's version from
// the preview, so a queue changed meanwhile gives 409 with outdated: true. The task goes in a temporary file, never on
// the command line. Off with features.plans. ECO-6: without `plan` it is the board's "Add task" (board/addtask.js):
// the same call without --plan and --proposed (the owner's own action: a waiting task), with an optional
// form.project and form.client (left out: the default client), on also with the Plans room off.
const PLAN_ID = /^PL-[A-Za-z0-9ÆØÅæøå-]{1,60}$/;
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const DOMAIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const TASK_CLASSES = ['K', 'D', 'D+', 'U'];
const TITLE_MAX = 160;
const MISSION_MAX = 20000;
const FILES_MAX = 50;

/** One line of text: control characters out, trimmed, no leading "-" (it would read as a flag). */
const oneLine = (x) =>
  String(x ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .replace(/^-+\s*/, '');

/** The owned files from the form: a list, or text split on commas and line breaks. Repo-relative paths only. */
function formFiles(x) {
  const raw = Array.isArray(x) ? x : String(x ?? '').split(/[,\n]/);
  const files = [];
  const error = [];
  for (const f of raw.map((y) => String(y ?? '').trim()).filter(Boolean)) {
    const p = f.replace(/\\/g, '/');
    if (/[\u0000-\u001f\u007f]/.test(p) || p.startsWith('-') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..'))
      error.push(`files: ${f.slice(0, 80)} is not a path inside the project`);
    else if (!files.includes(p)) files.push(p);
  }
  if (files.length > FILES_MAX) error.push(`files: at most ${FILES_MAX}`);
  return { files, error };
}

/**
 * The checked call for POST /api/plan-to-task (pure, exported for the tests): the task to add and the queue.mjs
 * arguments for a temporary file, or the errors in words. The task never gets a status: add decides it (--proposed).
 * @returns {{ error: string[], plan?: string, task?: object, args?: (file: string) => string[] }}
 */
export function planToTaskCall(b) {
  const error = [];
  const form = b?.form && typeof b.form === 'object' ? b.form : {};
  // ECO-6: no plan (null, undefined or '') is the board's "Add task" in the top bar: the same checked call and the
  // same `add`, only without the plan link and --proposed (a waiting task). A plan that is given must still be a plan entry id.
  const plan = b?.plan == null || b.plan === '' ? null : String(b.plan);
  if (plan !== null && !PLAN_ID.test(plan)) error.push('invalid plan entry');
  const project = String(form.project ?? '').trim();
  if (project && !DOMAIN.test(project)) error.push('Project: one short word (letters, digits, dot, dash or underscore)');
  const id = String(form.id ?? '').trim();
  if (!TASK_ID.test(id)) error.push('Id: letters, digits, dot, dash or underscore, up to 41, starting with a letter or digit');
  const title = oneLine(form.title);
  if (!title) error.push('Title is missing');
  else if (title.length > TITLE_MAX) error.push(`Title is over ${TITLE_MAX} characters`);
  const cls = String(form.class ?? 'K');
  if (!TASK_CLASSES.includes(cls)) error.push(`Class must be one of ${TASK_CLASSES.join(', ')}`);
  const domain = String(form.domain ?? '').trim();
  if (!DOMAIN.test(domain)) error.push('Domain: one short word (letters, digits, dot, dash or underscore)');
  const mission = String(form.mission ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .trim();
  if (!mission) error.push('Mission is missing');
  else if (mission.length > MISSION_MAX) error.push(`Mission is over ${MISSION_MAX} characters`);
  const f = formFiles(form.files);
  error.push(...f.error);
  const client = clientValue(form.client);
  error.push(...client.error);
  if (b?.dry !== true && !expectValid(b?.expect)) error.push('invalid expect');
  if (error.length) return { error };
  const task = { id, title, class: cls, domain, mission, owned_files: f.files, ...(project ? { project } : {}), ...(client.value ? { client: client.value } : {}) };
  const expect = b.dry === true || b.expect == null ? null : String(b.expect);
  const args = (file) => [
    'add',
    '--file',
    file,
    // A plan entry's task is a proposal; the board's own "Add task" (no plan) is the owner's action on the keyed board,
    // so it is added as waiting (ECO-6 acceptance 1).
    ...(plan ? ['--plan', plan, '--proposed'] : []),
    '--answer-json',
    '--by',
    'theBoard',
    ...(b.dry === true ? ['--dry'] : []),
    ...(expect ? ['--expect-changed', expect] : []),
  ];
  return { error, plan, task, args };
}

async function planToTask(ctx, b) {
  const { FEATURES, queueJson, tmpDir } = ctx;
  const no = (message, status = 400) => ({ status, answer: { ok: false, message } });
  // The plan link needs the Plans room; the board's "Add task" (no plan, ECO-6) does not.
  const withPlan = !(b?.plan == null || b.plan === '');
  if (withPlan && !FEATURES.plans) return no('The Plans room is off (features.plans in queue.config.json).', 403);
  const c = planToTaskCall(b);
  if (c.error.length) return no(c.error.join('\n'));
  const forPlan = c.plan ? ` for ${c.plan}` : '';
  const tmp = path.join(tmpDir(), `queue-board-${process.pid}-${crypto.randomUUID()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(c.task));
  const clock = () => new Date().toLocaleTimeString('en-GB');
  try {
    const r = await queueJson(c.args(tmp));
    const ok = r.ok && r.data?.ok === true;
    if (b.dry === true) {
      // A refusal is part of the preview (can: false with the reason), as in POST /api/plan-bulk.
      return {
        status: 200,
        answer: ok
          ? {
              ok: true,
              dry: true,
              changed: r.data.changed ?? null,
              added: r.data.added ?? [],
              tasks: r.data.tasks ?? [],
              warnings: [...(r.data.warnings ?? []), ...(r.data.linkProblems ?? []).flatMap(linkProblemLines)],
              error: [],
              can: true,
            }
          : { ok: true, dry: true, changed: null, added: [], tasks: [], warnings: [], error: [errorText(r, 'ravenseat add failed')], can: false },
      };
    }
    ctx.clearQuick?.();
    if (!ok) {
      const outdated = r.code === 6 || r.data?.outdated === true;
      console.log(`${clock()} ${c.plan ? 'plan to task' : 'add task'} ${c.task.id}${c.plan ? ` (${c.plan})` : ''}: failed`);
      return {
        status: outdated ? 409 : 400,
        answer: {
          ok: false,
          outdated,
          message: outdated
            ? 'The queue has changed since the preview. Preview again.'
            : errorText(r, 'ravenseat add failed'),
        },
      };
    }
    console.log(`${clock()} ${c.plan ? 'plan to task' : 'add task'} ${c.task.id}${c.plan ? ` (${c.plan})` : ''}: ok`);
    const row = (r.data.added ?? []).find((x) => x?.id === c.task.id);
    const status = row?.status ?? (c.plan ? 'proposed' : 'waiting');
    return {
      status: 200,
      answer: {
        ok: true,
        id: c.task.id,
        plan: c.plan,
        status,
        message:
          status === 'proposed'
            ? `Added ${c.task.id}${forPlan} as a proposed task. It starts when approved (Approve on the board, or ravenseat approve ${c.task.id}).`
            : c.plan
              ? `Added ${c.task.id}${forPlan}; your auto-accept rules approved it, so it waits in the queue.`
              : `Added ${c.task.id}; it waits in the queue.`,
      },
    };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * A task's link problems from `add --answer-json` ({ id, problems: [{ kind, path?, anchor?, id? }] }, cli/taskLinksCheck.mjs
 * linkProblemsJson, lib/taskLinks.js) as lines for the preview. Exported for the tests.
 */
export function linkProblemLines(row) {
  const what = {
    plan: (p) => `the plan entry ${p.id ?? ''} is unknown or merged${p.mergedTo ? ` into ${p.mergedTo}` : ''}`,
    dead: (p) => `${p.path ?? '?'} does not exist`,
    anchor: (p) => `${p.path ?? '?'} has no heading ${p.anchor ?? ''}`.trim(),
    ignored: (p) => `${p.path ?? '?'} is gitignored, so a track cannot read it`,
  };
  return (Array.isArray(row?.problems) ? row.problems : []).map(
    (p) => `${row.id ?? 'task'}: ${(what[p?.kind] ?? (() => `link problem (${p?.kind ?? '?'})`))(p ?? {})}`,
  );
}

/** The handlers bound to the server's context (queue-board.mjs builds ctx once and calls them with the old arguments). */
export function planEditRoutes(ctx) {
  return {
    planCapture: (...args) => planCapture(ctx, ...args),
    planProposal: (...args) => planProposal(ctx, ...args),
    planBulk: (...args) => planBulk(ctx, ...args),
    planUndo: (...args) => planUndo(ctx, ...args),
    lawyerPackageWrite: (...args) => lawyerPackageWrite(ctx, ...args),
    planToTask: (...args) => planToTask(ctx, ...args),
  };
}
