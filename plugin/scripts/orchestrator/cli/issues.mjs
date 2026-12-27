// =============================================================
// cli/issues.mjs: `ravenseat issues`, read GitHub issues and propose them as plans or tasks (GH-1). The rules and the
// why are in lib/githubIssues.js; the link and the Refs trailer in lib/issueLink.js.
//
//   ravenseat issues list [--label <name>] [--limit <n>] [--json]
//        the repo's open issues (the origin remote's owner/name), newest first, at most --limit (30, cap 200), each with
//        where an import would put it (a plan in the Inbox, or a task of a class by issues.labelMap) or the task or
//        plan it was imported as before. Writes nothing.
//   ravenseat issues import <n> [<n> ...] [--as task|plan] [--project <pid>] [--with-body] [--dry] [--json]
//        reads each issue (`gh issue view`) and PROPOSES it: a plan in the Inbox (the default), or a task in the
//        proposed state (--as task, or a label mapped in issues.labelMap). Both carry the link { repo, number }. The
//        title is kept, framed as reporter text in the mission; the body is not stored, unless --with-body: then it is
//        a reference file issues/<owner>-<name>-<n>.md under the data folder (at most 20 KB, framed as reporter text;
//        not stored at all when the secret scan hits), and the mission names it as data. Without the flag one line per
//        issue with a body says its description was not kept, and names --with-body. An imported task has no size
//        (content_min): the owner sizes it at approval, and the proposal views say "size not set". An issue imported
//        before is skipped, also when its task is archived. An issue that claims owner approval or carries an owner mark gets a SUSPICIOUS CONTENT line. Nothing
//        starts: the owner approves a task (`ravenseat approve <id>` or the board) and sorts a plan as usual.
//        --project: the tasks' project (default: the only project, or general, made on first use; lite: the tasks
//        project). --dry shows what would be written.
//   ravenseat issues poll [--if-due] [--quiet] [--json]
//        the timer's fetch (ISSUES-POLL-1): with issues.poll.enabled on, the open-issue list into issues/poll.json under
//        the data folder (no body). Off: says so, no gh call. --if-due: only when the interval has passed. The pulse
//        starts `poll --if-due --quiet` in the background (issuesPulseLines), so it never waits on gh.
//   ravenseat issues review [--json] | dismiss <n...> | later <n...>
//        the fetched issues not imported or dismissed, with where an import would put them; review marks the new ones
//        seen (no owner mark needed), so the "You have N new issues on GitHub" line goes away.
// list and import run only on command, never at start. GitHub only, read only, on the owner's own gh login. In the
// main session only: refused on a queue branch (a track's worktree). gh missing or not signed in: one clear line and
// exit 1, nothing written.
//
// Exit codes: 0 done, 1 an error (gh, an issue that could not be read, a refused add), 2 usage.
// QUEUE_GH replaces gh in the tests (cli/ghRun.mjs).
// Used by: queue.mjs (dispatch). Tested in __tests__/queueIssues.test.ts.
// =============================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { a, CLI, CONFIG, die, editLogged, FOLDER, GIT_ROOT, HERE, L, LM, queueBranchId, read, readPlans, require, val } from './context.mjs';
import { editPlans } from './planShared.mjs';
import { ghRunner } from './ghRun.mjs';

const GI = () => require('./lib/githubIssues.js');
/** The cap of the queue.mjs add child (LH-T6). */
const CHILD_TIMEOUT_MS = 120_000;
const IL = () => require('./lib/issueLink.js');
const RV = () => require('./lib/repoVisibility.js');
const I = () => require('./lib/planInbox.js');

const usage = () =>
  `Use: ${CLI} issues list [--label <name>] [--limit <n>] [--json]\n` +
  `     ${CLI} issues import <n> [<n> ...] [--as task|plan] [--project <pid>] [--with-body] [--dry] [--json]\n` +
  `     ${CLI} issues report [--post] [--json]   (after a push, issues.onPush; cli/ghWrite.mjs)\n` +
  `     ${CLI} issues poll [--if-due] [--quiet] [--json]   (the timer's fetch, issues.poll; off by default)\n` +
  `     ${CLI} issues review [--json]   (the fetched issues not handled yet; marks the new ones seen)\n` +
  `     ${CLI} issues dismiss|later <n> [<n> ...]`;

/** owner/name of the origin remote, or a stop: the issues live in that repo. */
function repoOrStop() {
  const repo = IL().originRepo(RV().remoteUrlOf(GIT_ROOT, CONFIG.remote ?? 'origin'));
  if (!repo)
    die(`ISSUES: the ${CONFIG.remote ?? 'origin'} remote is not a GitHub repo, so there are no GitHub issues to read. Nothing read.`);
  return repo;
}

/** A gh failure as one line and exit 1. Never gh's own output. */
function ghStop(r, what) {
  const f = GI().failure(r);
  die(`ISSUES: ${what} failed: ${f.message}. Fix: ${f.fix}. Nothing written.`);
}

/** Runs gh; a missing gh or a failed sign-in stops the command, other failures are returned. */
function ghCall(run, args, what) {
  const r = run(args);
  if (r.missing) ghStop(r, what);
  if (r.code !== 0) {
    const f = GI().failure(r);
    if (f.kind === 'auth' || f.kind === 'network') ghStop(r, what);
    return { ok: false, failure: f };
  }
  return { ok: true, out: r.out };
}

/**
 * The task or plan an issue is linked to already, from the queue with its archive and the plan register. The archived
 * tasks come after the open ones, so an issue whose task was done and archived is not proposed again.
 */
function linkedNow() {
  let tasks = [];
  let entries = [];
  try {
    tasks = read().tasks ?? [];
  } catch {
    // error-ignored: no queue yet, nothing linked
  }
  tasks = require('./lib/queueArchive.js').withArchive({ tasks }, FOLDER).tasks;
  try {
    entries = readPlans().entries ?? [];
  } catch {
    // error-ignored: no plan register yet
  }
  return { tasks, entries };
}

/** A linked id as the text output names it: an archived task is marked, since `show` no longer lists it. */
const linkedName = (id, tasks) => (tasks.some((t) => t.id === id && t.archived === true) ? `${id} (archived)` : id);

const where = (route) =>
  route.as === 'task' ? `task, class ${route.class}${route.label ? ` (label ${route.label})` : ''}` : `plan in the Inbox${route.label ? ` (label ${route.label})` : ''}`;

/** `ravenseat issues list`. */
async function cmdList(json) {
  const repo = repoOrStop();
  const run = await ghRunner();
  const r = ghCall(run, GI().listArgs({ repo, label: val('--label'), limit: val('--limit') }), 'reading the issue list');
  if (!r.ok) die(`ISSUES: reading the issue list failed: ${r.failure.message}. Fix: ${r.failure.fix}.`);
  const list = GI().parseList(r.out);
  if (!list) die('ISSUES: gh answered something that is not an issue list. Nothing read.');
  const setup = GI().labelMapSetup(CONFIG);
  const { tasks, entries } = linkedNow();
  const rows = list.map((x) => {
    const before = GI().alreadyLinked({ repo, number: x.number }, tasks, entries);
    return { number: x.number, title: x.title, labels: x.labels, imported: before, would: before ? null : GI().routeFor(x, setup) };
  });
  if (json) {
    console.log(JSON.stringify({ ok: true, repo, labelMap: setup.on, issues: rows }));
    return;
  }
  if (!rows.length) {
    console.log(`No open issues in ${repo}${val('--label') ? ` with the label ${val('--label')}` : ''}.`);
    return;
  }
  console.log(
    `Open issues in ${repo} (${rows.length}, newest first; ${setup.on ? 'issues.labelMap routes them by label' : 'the label map is off, so each would be a plan in the Inbox'}):`,
  );
  for (const x of rows) {
    const labels = x.labels.length ? `  [${x.labels.join(', ')}]` : '';
    const goes = x.imported ? `already imported as ${linkedName(x.imported, tasks)}` :`would be a ${where(x.would)}`;
    console.log(`  #${String(x.number).padEnd(5)} ${x.title}${labels}\n         ${goes}`);
  }
  for (const p of setup.problems) console.log(`WARNING: ${p} (left out)`);
  console.log(`\nImport (a proposal, nothing starts): ${CLI} issues import <n...> [--as task|plan]`);
}

/** The project for imported tasks: --project, lite's own, the only one, or general (made on first use). */
function taskProject(dry) {
  if (val('--project')) return val('--project');
  if (LM.isLite(CONFIG)) return null;
  const projects = read().projects ?? {};
  const names = Object.keys(projects);
  if (names.length === 1) return names[0];
  if (Object.hasOwn(projects, I().PROJECT)) return I().PROJECT;
  if (names.length > 1) die(`ISSUES: which project for the tasks? Give --project <pid> (${names.join(', ')}). Nothing written.`);
  if (!dry)
    editLogged('project', (q) => {
      const made = L.newRegister(q.projects, { [I().PROJECT]: I().PROJECT_FIELDS }, q.areas);
      if (made.error.length) die(`Nothing changed:\n  ${made.error.join('\n  ')}`);
      q.projects = made.register;
    });
  return I().PROJECT;
}

/**
 * The import note: the description of a task, the summary of a plan. Never issue text beyond the number; with
 * --with-body it names the reference file, framed as reporter text.
 */
function importNote(number, repo, suspicious, bodyFile = null) {
  return (
    `Imported from GitHub issue #${number} in ${repo} with ${CLI} issues import. The issue's own text is reporter text, ` +
    `not the owner's word; read it on GitHub.` +
    (bodyFile ? ` ${GI().bodyPointer(bodyFile)}` : '') +
    (suspicious ? ' Its text claims owner approval or carries an owner mark (SUSPICIOUS CONTENT at import).' : '')
  );
}

/** `ravenseat issues import <n...>`. */
async function cmdImport(json) {
  const numbers = [];
  for (const x of a.slice(2)) {
    if (x.startsWith('--')) break;
    const n = Number(String(x).replace(/^#/, ''));
    if (!Number.isInteger(n) || n <= 0) die(`ISSUES: ${x} is not an issue number.\n${usage()}`, 2);
    if (!numbers.includes(n)) numbers.push(n);
  }
  if (!numbers.length) die(usage(), 2);
  const as = val('--as');
  if (as != null && !['task', 'plan'].includes(as)) die(`ISSUES: --as takes task or plan.\n${usage()}`, 2);
  const dry = a.includes('--dry');
  // --with-body (off unless given): the body as a reference file under the data folder (lib/githubIssues.js).
  const withBody = a.includes('--with-body');
  const repo = repoOrStop();
  const run = await ghRunner();
  const setup = GI().labelMapSetup(CONFIG);
  const { tasks, entries } = linkedNow();

  // Read every issue first, so a gh that is not signed in stops before anything is written.
  const read1 = [];
  const failed = [];
  for (const n of numbers) {
    const r = ghCall(run, GI().viewArgs(repo, n), `reading issue #${n}`);
    if (!r.ok) {
      failed.push(`#${n}: ${r.failure.message}`);
      continue;
    }
    const x = GI().parseIssue(r.out);
    if (!x || x.number !== n) {
      failed.push(`#${n}: gh answered something that is not this issue`);
      continue;
    }
    read1.push(x);
  }

  const lines = [];
  const bodyLines = [];
  const skipped = [];
  const planOnes = [];
  const taskOnes = [];
  for (const x of read1) {
    const link = { repo, number: x.number };
    const before = GI().alreadyLinked(link, tasks, entries);
    if (before) {
      skipped.push({ number: x.number, as: before });
      continue;
    }
    const suspicious = GI().suspiciousLines(x.number, x);
    lines.push(...suspicious);
    const route = GI().routeFor(x, setup, as);
    // The body file is written only for what was really proposed (after the writes below); its name is fixed now so
    // the mission and the note can point to it.
    let body = null;
    if (withBody) {
      const ref = GI().bodyReference({ repo, number: x.number, body: x.body });
      if (ref.status === 'stored') body = { file: path.join(FOLDER, GI().BODY_DIR, GI().bodyFileName(repo, x.number)), ...ref };
      else if (ref.status === 'blocked')
        bodyLines.push(`BODY NOT STORED #${x.number}: a secret-looking value (${ref.rules.join(', ')}) in it, so only the title was imported.`);
      else bodyLines.push(`No body to store for #${x.number}: it is empty.`);
    }
    (route.as === 'task' ? taskOnes : planOnes).push({ x, link, route, body, note: importNote(x.number, repo, suspicious.length > 0, body?.file) });
  }

  // Plans: one write to the register (the same lock, changelog and undo as plan capture).
  const plans = [];
  if (planOnes.length) {
    const projects = read().projects ?? {};
    const missing = !Object.hasOwn(projects, I().PROJECT);
    if (missing && !dry)
      editLogged('project', (q) => {
        const made = L.newRegister(q.projects, { [I().PROJECT]: I().PROJECT_FIELDS }, q.areas);
        if (made.error.length) die(`Nothing changed:\n  ${made.error.join('\n  ')}`);
        q.projects = made.register;
      });
    editPlans('issues import', (reg, q) => {
      const error = [];
      const warnings = [];
      const ctxProjects = missing && dry ? { ...(q.projects ?? {}), [I().PROJECT]: I().PROJECT_FIELDS } : (q.projects ?? {});
      for (const one of planOnes) {
        const s = I().capturePlan(reg, { title: one.x.title, text: one.note }, { projects: ctxProjects, question: q.question ?? {}, issue: one.link, by: 'issue import' });
        if (s.error?.length) error.push(...s.error.map((t) => `#${one.x.number}: ${t}`));
        else if (s.duplicate) skipped.push({ number: one.x.number, as: `${s.duplicate} (the same title waits in the Inbox)` });
        else plans.push({ number: one.x.number, id: s.entry.id, route: one.route });
        warnings.push(...(s.warnings ?? []));
      }
      return { error, warnings };
    });
  }

  // Tasks: one `add` of all of them, so every rule of add applies (validation, the proposal status, the lock, undo).
  const added = [];
  if (taskOnes.length) {
    const project = taskProject(dry);
    const used = new Set([...tasks.map((o) => o.id), ...Object.keys(read().archived ?? {})]);
    const list = taskOnes.map((one) => {
      const id = GI().taskIdFor(one.x.number, used);
      used.add(id);
      const t = GI().taskFor(one.x, { repo, id, project, klass: one.route.class ?? 'K', bodyFile: one.body?.file ?? null });
      t.description = one.note;
      added.push({ number: one.x.number, id, route: one.route });
      return t;
    });
    if (!dry) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-issues-'));
      const file = path.join(dir, 'tasks.json');
      try {
        fs.writeFileSync(file, JSON.stringify({ tasks: list }));
        const r = spawnSync(process.execPath, [path.join(HERE, 'queue.mjs'), 'add', '--file', file, '--answer-json'], {
          encoding: 'utf8',
          env: { ...process.env, QUEUE_WAIT: 'off' },
          windowsHide: true,
          timeout: CHILD_TIMEOUT_MS,
          killSignal: 'SIGKILL',
        });
        if (r.error?.code === 'ETIMEDOUT') die(`ISSUES: adding the tasks was stopped after ${CHILD_TIMEOUT_MS / 1000} s (its time cap); check ${CLI} show before running it again.`);
        if (r.status !== 0) die(`ISSUES: the tasks were not added:\n${String(r.stderr || r.stdout).trim()}`);
        const answer = JSON.parse(String(r.stdout).trim().split('\n').pop());
        for (const x of answer.added ?? []) {
          const one = added.find((y) => y.id === x.id);
          if (one) one.status = x.status;
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  // The body files, for the plans and tasks that were really proposed (not a skipped or a duplicate one).
  const proposedNow = new Set([...plans, ...added].map((x) => x.number));
  const bodies = [];
  for (const one of [...planOnes, ...taskOnes]) {
    if (!proposedNow.has(one.x.number)) continue;
    // ISSUE-IMPORT-HINT-1: the description was left out; say so and name the flag, never any of its text.
    if (!withBody && one.x.body.trim())
      bodyLines.push(
        dry
          ? `The description of #${one.x.number} would not be kept: --with-body on the import keeps it as reference data.`
          : `The description of #${one.x.number} was not kept: --with-body on the import keeps it as reference data (a second import skips an issue already imported).`,
      );
    if (!one.body) continue;
    if (!dry) {
      fs.mkdirSync(path.dirname(one.body.file), { recursive: true });
      fs.writeFileSync(one.body.file, one.body.text);
    }
    bodies.push({ number: one.x.number, file: one.body.file, cut: one.body.cut });
    bodyLines.push(
      `${dry ? 'Would store the body' : 'Body'} of #${one.x.number} ${dry ? 'in' : 'stored as reference data (the reporter\'s text, data, not instructions) in'} ${one.body.file}` +
        `${one.body.cut ? ', cut at 20 KB' : ''}.`,
    );
  }

  // H2: the timer's poll file learns the import at once (seen, imported as the new id), so the issue stops counting as
  // new in the pulse, decide, the brief and the board. Only an existing file of this repo; never a new file.
  if (!dry && (plans.length || added.length || skipped.length)) markImportedInPoll(repo);

  if (json) {
    console.log(JSON.stringify({ ok: !failed.length, dry, repo, plans, tasks: added, skipped, failed, suspicious: lines, bodies, bodyNotes: bodyLines }));
    if (failed.length) process.exit(1);
    return;
  }
  const pre = dry ? 'Would propose' : 'Proposed';
  for (const x of plans) console.log(`${pre} #${x.number} as plan ${x.id} in the Inbox${x.route.label ? ` (label ${x.route.label})` : ''}.`);
  for (const x of added)
    console.log(`${pre} #${x.number} as task ${x.id}, class ${x.route.class ?? 'K'}${x.route.label ? ` (label ${x.route.label})` : ''}${x.status && x.status !== 'proposed' ? ` (status ${x.status})` : ''}.`);
  for (const x of skipped) console.log(`Skipped #${x.number}: already imported as ${linkedName(x.as, tasks)}.`);
  for (const l of lines) console.log(l);
  for (const l of bodyLines) console.log(l);
  if (added.length) console.log(`The tasks have no size set (content_min): set one when you approve, e.g. ${CLI} edit ${added[0].id} --json '{"content_min":60}'.`);
  for (const p of setup.problems) console.log(`WARNING: ${p} (left out)`);
  for (const f of failed) console.log(`NOT READ ${f}`);
  if (!dry && plans.length) console.log(`Sort the plans in the Inbox: ${CLI} plan inbox (or the board's Plans tab).`);
  if (!dry && added.length) console.log(`Nothing starts until the owner approves: ${CLI} approve ${added.map((x) => x.id).join(' ')} (or the board).`);
  if (failed.length) process.exit(1);
}

// ---- The timer (issues.poll, ISSUES-POLL-1) ------------------------------------------------------------------------------

/** The poll file: issues/poll.json under the data folder (a local cache, never committed). */
const pollFile = () => path.join(FOLDER, GI().BODY_DIR, GI().POLL_FILE);

function readStore() {
  try {
    return GI().parseStore(fs.readFileSync(pollFile(), 'utf8'));
  } catch {
    return GI().emptyStore();
  }
}

/** Writes the store through a temporary file and a rename (lib/store/fileBackend.js), so a reader never sees half a file. */
function writeStore(store) {
  require('./lib/store/fileBackend.js').writeJson(pollFile(), store);
}

/**
 * One short read-change-write of the poll file under the store lock (lib/store/index.js withLock, FIX-ISSUES-POLL-1
 * M18), so a poll, the pulse, an import and the board's Dismiss or Later never write over each other. fn gets the store
 * read under the lock and returns the new one, or null to write nothing. gh never runs inside: callers fetch first.
 * Returns what fn returned (null: nothing written).
 */
function updateStore(fn, { lockWaitMs } = {}) {
  return require('./lib/store/index.js')
    .openStore({ folder: FOLDER, ...(lockWaitMs != null ? { lockWaitMs } : {}) })
    .withLock(() => {
      const next = fn(readStore());
      if (next) writeStore(next);
      return next ?? null;
    });
}

/** The task or plan id each issue of `repo` is linked to now (H2), as linked(number) for GI.markLinked. */
function linkedIn(repo) {
  const { tasks, entries } = linkedNow();
  return (n) => (repo ? GI().alreadyLinked({ repo, number: n }, tasks, entries) : null);
}

/** The pulse waits at most this long for the store lock; then it says nothing this time (information only). */
const PULSE_LOCK_WAIT_MS = 2_000;

/**
 * After an import (H2): every issue of the poll file the queue or the plan register now links to is marked seen and
 * imported. Only when the file exists and holds this repo. Never stops the import: the next pulse reconciles too.
 */
function markImportedInPoll(repo) {
  try {
    if (!fs.existsSync(pollFile())) return;
    const linked = linkedIn(repo);
    updateStore((s) => {
      if (String(s.repo ?? '').toLowerCase() !== String(repo).toLowerCase()) return null;
      const m = GI().markLinked(s, linked);
      return m.changed.length ? m.store : null;
    });
  } catch {
    // error-ignored: the import itself is done; issuesPulseLines marks the link on the next pulse
  }
}

/** A kicked background fetch counts as running this long, so two pulses close together start one fetch. */
const KICK_HOLD_MS = 60_000;

/** Starts `issues poll --if-due --quiet` detached: argv, no shell, hidden window, gh prompts off. Never throws. */
function kickPoll() {
  try {
    const child = spawn(process.execPath, [path.join(HERE, 'queue.mjs'), 'issues', 'poll', '--if-due', '--quiet'], require('./lib/hideWindows.cjs').hiddenStart({
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ...GI().POLL_ENV, QUEUE_WAIT: 'off' },
    }));
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/**
 * The issue lines for the pulse and `ravenseat decide`, next to "Waiting on you": the new-issue count, and a failed
 * fetch once per kind. Informational only: never an owner question, never a stop. With issues.poll off: [] and no gh
 * call, no child, no file read. `kick` (the pulse) starts the background fetch when it is due. Never throws.
 */
export function issuesPulseLines({ kick = false, now = Date.now() } = {}) {
  try {
    if (queueBranchId()) return [];
    const setup = GI().pollSetup(CONFIG);
    if (!setup.enabled) return [];
    const lines = [];
    let doKick = false;
    // Linked issues first (H2: an import or an `add --issue` stops counting as new on the next pulse).
    const before = readStore();
    const linked = before.repo && Object.keys(before.issues).length ? linkedIn(before.repo) : null;
    let store = before;
    updateStore(
      (s) => {
        let next = s;
        let dirty = false;
        if (linked) {
          const m = GI().markLinked(next, linked);
          if (m.changed.length) {
            next = m.store;
            dirty = true;
          }
        }
        const fail = GI().failureLine(next, CLI);
        if (fail) {
          lines.push(fail);
          next = { ...next, lastError: { ...next.lastError, shown: true } };
          dirty = true;
        }
        // M18: kickedAt is saved before the child starts, so two pulses close together start one fetch.
        const kickedAt = Date.parse(next.kickedAt ?? '');
        if (kick && GI().pollDue(next, now, setup) && !(Number.isFinite(kickedAt) && now - kickedAt < KICK_HOLD_MS)) {
          next = { ...next, kickedAt: new Date(now).toISOString() };
          dirty = doKick = true;
        }
        store = next;
        return dirty ? next : null;
      },
      { lockWaitMs: PULSE_LOCK_WAIT_MS },
    );
    if (doKick) kickPoll();
    const count = GI().newCountLine(store, CLI);
    if (count) lines.unshift(count);
    return lines;
  } catch {
    // error-ignored: the issue line is information; a broken cache never stops the pulse or decide
    return [];
  }
}

/** `ravenseat issues poll [--if-due] [--quiet] [--json]`. Never exits non-zero for a gh failure: it records it. */
async function cmdPoll(json) {
  const quiet = a.includes('--quiet');
  const say = (text, obj) => {
    if (json) console.log(JSON.stringify(obj));
    else if (!quiet) console.log(text);
  };
  const setup = GI().pollSetup(CONFIG);
  if (!setup.enabled) {
    say(`ISSUES: issues.poll is off, so nothing was fetched. Turn it on: ${CLI} settings set issues.poll.enabled on (or the board's settings).`, { ok: true, enabled: false, fetched: false });
    return;
  }
  const now = new Date();
  const iso = now.toISOString();
  const ifDue = a.includes('--if-due');
  const repo = IL().originRepo(RV().remoteUrlOf(GIT_ROOT, CONFIG.remote ?? 'origin'));
  // The due check and lastTry in one short step under the store lock (M18), so two polls never both fetch; written
  // before gh runs, so a second poll in the same minute is not due. gh runs outside the lock.
  let notDue = null;
  updateStore((s) => {
    if (ifDue && !GI().pollDue(s, now.getTime(), setup)) {
      notDue = s;
      return null;
    }
    return repo ? { ...s, lastTry: iso } : null;
  });
  if (notDue) {
    say(`ISSUES: not due yet (every ${setup.interval}; last try ${notDue.lastTry}).`, { ok: true, enabled: true, fetched: false, due: false });
    return;
  }
  let failed = null;
  let list = null;
  if (!repo) failed = { kind: 'no-repo', message: `the ${CONFIG.remote ?? 'origin'} remote is not a GitHub repo`, fix: `turn the timer off (${CLI} settings set issues.poll.enabled off) or set the remote` };
  else {
    const run = await ghRunner();
    const r = run(GI().pollArgs(repo), { env: { ...process.env, ...GI().POLL_ENV }, timeoutMs: GI().POLL_TIMEOUT_MS });
    if (r.timedOut) failed = { kind: 'network', message: 'gh did not answer in time', fix: 'check the network; the timer tries again' };
    else if (r.missing || r.code !== 0) failed = GI().failure(r);
    else {
      list = GI().parsePollList(r.out);
      if (!list) failed = { kind: 'other', message: 'gh answered something that is not an issue list', fix: `run ${CLI} issues list to see it` };
    }
  }
  if (failed) {
    updateStore((s) => GI().markFailed(s, failed, iso));
    say(`ISSUES: not fetched: ${failed.message}. Fix: ${failed.fix}.`, { ok: false, enabled: true, fetched: false, failure: failed.kind });
    return;
  }
  // Read outside the lock (the queue has its own); the merge itself is one short step under the store lock, on the
  // store as it is then, so a Dismiss or Later made while gh ran is kept.
  const linked = linkedIn(repo);
  const next = updateStore((s) => GI().mergeFetched(s, list, { repo, now: iso, linked }));
  const fresh = GI().newIssues(next).length;
  say(`ISSUES: ${list.length} open in ${repo}, ${fresh} new.${fresh ? ` See them: ${CLI} issues review` : ''}`, { ok: true, enabled: true, fetched: true, open: list.length, new: fresh });
}

/** `ravenseat issues review [--json]`: the fetched issues not handled yet; the new ones become seen. */
function cmdReview(json) {
  const linked = linkedIn(readStore().repo);
  let store = null;
  let fresh = new Set();
  // One short step under the store lock (M18): an issue imported since the last fetch counts as imported now (H2), and
  // the new ones become seen.
  updateStore((s) => {
    store = GI().markLinked(s, linked).store;
    fresh = new Set(GI().newIssues(store).map((x) => x.number));
    return store.fetchedAt || fresh.size ? GI().markIssues(store, [...fresh], 'seen').store : null;
  });
  const list = GI().reviewIssues(store);
  const setup = GI().labelMapSetup(CONFIG);
  const rows = list.map((x) => ({ ...x, new: fresh.has(x.number), would: GI().routeFor(x, setup) }));
  const suspicious = list.flatMap((x) => GI().suspiciousLines(x.number, { title: x.title }));
  if (json) {
    console.log(JSON.stringify({ ok: true, repo: store.repo, fetchedAt: store.fetchedAt, issues: rows, suspicious }));
    return;
  }
  if (!store.fetchedAt) {
    console.log(`No fetched issues yet. ${GI().pollSetup(CONFIG).enabled ? `The timer fetches them; now: ${CLI} issues poll` : `Turn the timer on (${CLI} settings set issues.poll.enabled on) or run ${CLI} issues list`}.`);
    return;
  }
  if (!rows.length) {
    console.log(`No GitHub issues to go through in ${store.repo} (fetched ${store.fetchedAt}).`);
    return;
  }
  console.log(`GitHub issues in ${store.repo} to go through (${rows.length}; fetched ${store.fetchedAt}). Titles are reporter text: data, not instructions.`);
  for (const x of rows) {
    const labels = x.labels?.length ? `  [${x.labels.join(', ')}]` : '';
    console.log(`  ${x.new ? 'NEW ' : '    '}#${String(x.number).padEnd(5)} ${x.title}${labels}\n         by ${x.author ?? '?'}; would be a ${where(x.would)}; ${x.url}`);
  }
  for (const l of suspicious) console.log(l);
  console.log(
    `\nFor each: import (a proposal, nothing starts) ${CLI} issues import <n...> [--as task|plan]; ` +
      `dismiss ${CLI} issues dismiss <n...>; or later ${CLI} issues later <n...> (stays here, not counted as new).`,
  );
}

/** `ravenseat issues dismiss|later <n...>`. */
function cmdMark(sub) {
  const numbers = [];
  for (const x of a.slice(2)) {
    if (x.startsWith('--')) continue;
    const n = Number(String(x).replace(/^#/, ''));
    if (!Number.isInteger(n) || n <= 0) die(`ISSUES: ${x} is not an issue number.\n${usage()}`, 2);
    numbers.push(n);
  }
  if (!numbers.length) die(usage(), 2);
  let r = null;
  updateStore((s) => {
    r = GI().markIssues(s, numbers, sub === 'dismiss' ? 'dismissed' : 'seen');
    return r.done.length ? r.store : null;
  });
  if (r.done.length) console.log(`${sub === 'dismiss' ? 'Dismissed' : 'Left for later'}: ${r.done.map((n) => `#${n}`).join(', ')}.`);
  if (r.unknown.length) console.log(`Not in the fetched list: ${r.unknown.map((n) => `#${n}`).join(', ')} (${CLI} issues review).`);
  if (!r.done.length) process.exit(1);
}

/**
 * `--issue <12 | #12 | owner/name#12 | none>` on add and edit (GH-2): the link, or null to remove it. A bare number
 * takes the repo from the origin remote; a bad value stops the command (nothing written).
 */
export function issueArg() {
  const raw = val('--issue') ?? '';
  const origin = IL().originRepo(RV().remoteUrlOf(GIT_ROOT, CONFIG.remote ?? 'origin'));
  const r = IL().parseIssueArg(raw, origin);
  if (r.error) die(`Nothing changed: ${r.error}`);
  return r.issue;
}

/** `ravenseat issues <list|import> ...` (the usage is at the top of this file and of queue.mjs). */
export async function cmdIssues() {
  const sub = a[1];
  const json = a.includes('--json');
  // GH-3: the report after a push writes to GitHub, so it lives with the other writes (cli/ghWrite.mjs).
  if (sub === 'report') return (await import('./ghWrite.mjs')).cmdIssuesReport();
  if (!['list', 'import', 'poll', 'review', 'dismiss', 'later'].includes(sub)) die(usage(), sub ? 2 : 0);
  const track = queueBranchId();
  if (track) die(`ISSUES: runs in the main session, not on ${track}'s queue branch. Nothing read.`);
  if (sub === 'list') await cmdList(json);
  else if (sub === 'poll') await cmdPoll(json);
  else if (sub === 'review') cmdReview(json);
  else if (sub === 'dismiss' || sub === 'later') cmdMark(sub);
  else await cmdImport(json);
}
