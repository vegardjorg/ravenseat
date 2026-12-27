// =============================================================
// cli/projects.mjs: the project and priority commands: projects, project, area, areas, focus, park, continue and rank.
//
// The project register (prefixes, names), the areas, the focus stages (the order work is taken in), park/continue of a
// project, and rank (the order inside the queue). The writes that undo can take back go through editLogged. park and
// continue also hold a task in review (REVIEW-HOLD-1, the rule in lib/logic/reviewHold.js).
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/queueFocus.test.ts, queueBulk.test.ts, queueBoardPlan.test.ts, queueBoardBulk.test.ts, queueBoard.test.ts.
// =============================================================

import fs from 'node:fs';

import {
  a, byName, checkExpect, CLI, CONFIG, cut, die, edit, editLogged, hasLock, L, lastEntry, LOCK, P, PLUGIN_BY, positional, queueBranchId,
  read, readPlans, require, SF, stopIfNewer, uncommittedPaths, undoHint, val, values, WIDTH, withLock, write, writePlans,
} from './context.mjs';
import { reenterTasks } from './run.mjs';

const RH = require('./lib/logic/reviewHold.js');

/** `ravenseat projects --others` (PROJECTS-GLANCE-1): what waits on you in the other projects on this machine, read only. */
function printOthers() {
  const PG = require('./lib/projectsGlance.js');
  const rows = PG.readOthers({ dir: require('./lib/sleepGap.js').machineDir(), folder: CONFIG.root, config: CONFIG });
  for (const l of PG.othersLines(rows, { config: CONFIG })) console.log(l);
}

/** `ravenseat projects` (the usage is at the top of queue.mjs). */
export function cmdProjects() {
  if (a.includes('--others')) return printOthers();
  // ---- Project and feature ----
  const queue = read();
  if (!Object.keys(queue.projects ?? {}).length)
    console.log(
      'The register is empty: create one with ravenseat project <pid> --title "..." --prefix EX- (or edit-many --file).\n',
    );
  for (const r of L.projectOverview(queue)) {
    const parts = [
      `${r.done}/${r.total} done`,
      `${r.min_left} min left`,
      r.activeOnes ? `${r.activeOnes} active` : null,
      r.picked ? `${r.picked} picked` : null,
      r.qa ? `${r.qa} in QA` : null,
      r.proposed ? `${r.proposed} proposed` : null,
      r.pause ? 'PAUSE' : null,
      r.priority_bonus
        ? `priority ${r.priority_bonus > 0 ? '+' : ''}${r.priority_bonus}`
        : null,
      !r.in_register && r.pid !== L.WITHOUT_PROJECT ? 'not in the register' : null,
    ].filter(Boolean);
    console.log(cut(`${r.pid.padEnd(16)} ${parts.join(' · ')}`, WIDTH));
    const prefixes = queue.projects?.[r.pid]?.prefixes ?? [];
    const ar = queue.projects?.[r.pid]?.area;
    const info = [
      r.title,
      r.plan,
      prefixes.length ? `prefix ${prefixes.join(' ')}` : null,
      ar ? `area ${ar}` : null,
      queue.projects?.[r.pid]?.phase ? `phase ${queue.projects[r.pid].phase}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    if (info) console.log(`  ${cut(info, WIDTH - 2)}`);
    if (r.ownerQuestion.length) {
      const sp = r.ownerQuestion
        .slice(0, 3)
        .map((e) => `${e.sp} (${e.tasks})`)
        .join(', ');
      const more = r.ownerQuestion.length > 3 ? ` +${r.ownerQuestion.length - 3} more` : '';
      console.log(`  ${cut(`↳ waiting on the owner: ${sp}${more}`, WIDTH - 2)}`);
    }
  }
}

/** The plan entries (not the archive) that point at a project, from the plan register. */
const planEntriesFor = (reg, pid) => (reg.entries ?? []).filter((p) => p?.project === pid);

/**
 * `project <pid> --rename <new>` and `project <pid> --delete` (IN-8, finding #23). One lock for the queue and the plan
 * register, so no other command sees half a rename. The queue side is one changelog entry (tasks, register and the focus
 * order as a `focus: true` change), which `ravenseat undo` takes back; the plan entries are one entry in the plan
 * register's own changelog (`ravenseat plan undo`). Archived plan entries are a frozen record and keep the old id.
 */
function renameOrDelete(pid, to) {
  const action = to == null ? 'project delete' : 'project rename';
  const r = withLock(() => {
    const queue = read();
    checkExpect(queue);
    const reg = readPlans();
    const linked = to == null ? [] : planEntriesFor(reg, pid);
    // Before the queue is written: a plans.json that cannot be changed would leave its entries on the old id.
    if (linked.length) stopIfNewer(reg, 'plans.json');
    const was = L.cloneJson({ tasks: queue.tasks ?? [], projects: queue.projects ?? {}, order: queue.focus?.order ?? null });
    const s =
      to == null
        ? L.deleteProject(queue, pid, { planEntries: planEntriesFor(reg, pid).length })
        : L.renameProject(queue, pid, to);
    if (s.error.length) die(`Nothing changed:\n  ${s.error.join('\n  ')}`);
    const changes = L.bulkDiff({ tasks: was.tasks, projects: was.projects }, queue);
    if (queue.focus && !L.equalValue(was.order, queue.focus.order ?? null))
      changes.push({ focus: true, field: 'order', before: was.order, after: L.cloneJson(queue.focus.order) });
    const entry = L.logChange(queue, { by: byName(), action, changes, now: new Date().toISOString() });
    write(queue);
    let plans = 0;
    if (linked.length) {
      const before = L.cloneJson({ entries: reg.entries, documents: reg.documents });
      for (const p of linked) p.project = to;
      plans = P.planDiff(before, reg).length;
      if (P.logChange(reg, { by: byName(), action, changes: P.planDiff(before, reg) })) writePlans(reg);
    }
    return { ...s, plans, entry };
  });
  if (to == null) console.log(`Deleted project ${pid}${r.cancelled ? ` (its ${r.cancelled} cancelled task(s) keep the old id as history)` : ''}.`);
  else
    console.log(
      `Renamed project ${pid} to ${to}: ${r.tasks} task(s), ${r.steps} focus step(s), ${r.plans} plan entr${r.plans === 1 ? 'y' : 'ies'}.`,
    );
  if (r.entry) console.log(`Changelog no. ${r.entry.nr}; undo: ravenseat undo${r.plans ? ' (plan entries: ravenseat plan undo)' : ''}`);
}

/** `ravenseat project` (the usage is at the top of queue.mjs). */
export function cmdProject() {
  const pid = a[1];
  if (!pid || pid.startsWith('--'))
    die(
      'project <pid> [--title ..] [--plan ..] [--prefix EX- ...] [--pause | --continue] [--priority N] [--area <oid|none>] [--file-root <path ...>] [--phase plan|none] | project <pid> --rename <new> | project <pid> --delete',
    );
  if (a.includes('--rename') || a.includes('--delete')) {
    if (a.includes('--rename') && a.includes('--delete')) die('choose one of --rename and --delete');
    const to = a.includes('--rename') ? val('--rename') : null;
    if (a.includes('--rename') && !to) die('project <pid> --rename <new id>');
    return renameOrDelete(pid, to);
  }
  if (a.includes('--pause') && a.includes('--continue')) die('choose one of --pause and --continue');
  const field = {};
  if (val('--title') != null) field.title = val('--title');
  if (val('--plan') != null) field.plan = val('--plan');
  if (a.includes('--prefix')) field.prefixes = values('--prefix');
  if (a.includes('--pause')) field.pause = true;
  if (a.includes('--continue')) field.pause = null;
  // The area the project belongs to ("none" takes it out).
  if (val('--area') != null)
    field.area = val('--area') === 'none' ? null : val('--area');
  if (val('--priority') != null) {
    const n = Number(String(val('--priority')).replace(',', '.'));
    if (!Number.isFinite(n))
      die('--priority must be a number (bonus to the priority, e.g. 20 or -10)');
    field.priority_bonus = n === 0 ? null : n;
  }
  // File roots (a signal for classify); --file-root without values removes the list.
  if (a.includes('--file-root')) {
    const r = values('--file-root');
    field.fileRoot = r.length ? r : null;
  }
  // Phase plan = the project exists in the planning work, but has no queue tasks yet ("none" removes it).
  if (val('--phase') != null) field.phase = val('--phase') === 'none' ? null : val('--phase');
  const r = editLogged('project', (queue) => {
    const fresh = !Object.hasOwn(queue.projects ?? {}, pid);
    const reg = L.newRegister(queue.projects, { [pid]: field }, queue.areas);
    if (reg.error.length) die(`Nothing changed:\n  ${reg.error.join('\n  ')}`);
    if (field.phase === 'plan') {
      const includesOr = queue.tasks.filter(
        (o) => o.status !== 'cancelled' && L.projectFor(o, reg.register) === pid,
      ).length;
      if (includesOr)
        die(
          `Nothing changed: ${pid} has ${includesOr} queue task(s); phase plan only applies to projects without queue tasks.`,
        );
    }
    queue.projects = reg.register;
    // One-char prefixes and overlapping prefixes (the longest prefix wins, projectFor). Report, do not refuse.
    const warnings = L.prefixWarnings(queue.projects, { pid });
    const count = queue.tasks.filter((o) => L.projectFor(o, queue.projects) === pid).length;
    return { new: fresh, p: queue.projects[pid], count, warnings };
  });
  console.log(
    `${r.new ? 'Created' : 'Changed'} project ${pid} (${r.count} tasks): ${JSON.stringify(r.p)}`,
  );
  for (const x of r.warnings) console.log(`WARNING: ${x}`);
  if (undoHint()) console.log(undoHint());
}

/** `ravenseat area` (the usage is at the top of queue.mjs). */
export function cmdArea() {
  // ---- Areas, focus and parking ----
  const oid = a[1];
  if (!oid || oid.startsWith('--'))
    die(
      'area <oid> [--title "..."] [--description "..."] [--projects <pid> ...] [--remove <pid> ...] | area <oid> --delete',
    );
  const field = {};
  if (val('--title') != null) field.title = val('--title');
  if (a.includes('--description')) field.description = val('--description') || null;
  if (a.includes('--projects')) field.projects = values('--projects');
  if (a.includes('--remove')) field.remove = values('--remove');
  if (a.includes('--delete')) field.delete = true;
  const r = edit((queue) => {
    // The board sends --expect-changed (the queue's version from the preview); exit 6 when the queue has changed since.
    checkExpect(queue);
    const s = L.setArea(queue, oid, field);
    if (s.error.length) die(`Nothing changed:\n  ${s.error.join('\n  ')}`);
    return s;
  });
  if (r.deleted) console.log(`Deleted area ${oid}.`);
  else
    console.log(
      `${r.new ? 'Created' : 'Changed'} area ${oid}: ${JSON.stringify(r.area)}` +
        `${r.moved.length ? `; projects in: ${r.moved.join(', ')}` : ''}` +
        `${r.removed.length ? `; taken out: ${r.removed.join(', ')}` : ''}`,
    );
}

/** `ravenseat areas` (the usage is at the top of queue.mjs). */
export function cmdAreas() {
  const queue = read();
  if (!Object.keys(queue.areas ?? {}).length)
    console.log(
      'No areas yet: create one with ravenseat area <oid> --title "..." --projects <pid> ...\n',
    );
  for (const r of L.areaOverview(queue)) {
    const parts = [
      `${r.waiting} waiting`,
      `${r.readyOnes} ready`,
      `${r.min_left} min left`,
      r.activeOnes ? `${r.activeOnes} active` : null,
      r.parked ? `${r.parked} parked` : null,
      !r.in_register && r.oid !== L.WITHOUT_AREA ? 'not in the register' : null,
    ].filter(Boolean);
    console.log(cut(`${r.oid.padEnd(18)} ${parts.join(' · ')}`, WIDTH));
    const info = [r.title, r.description].filter(Boolean).join(' · ');
    if (info) console.log(`  ${cut(info, WIDTH - 2)}`);
    if (r.projects.length)
      console.log(`  ${cut(`projects: ${r.projects.join(', ')}`, WIDTH - 2)}`);
  }
}

/** `ravenseat focus` (the usage is at the top of queue.mjs). */
export function cmdFocus() {
  const under = a[1];
  if (under === 'set') {
    const order = positional(2, ['--rest', '--to', '--name', '--by', '--continue-when-empty']);
    const rest = val('--rest');
    // --continue-when-empty on|off: this focus's own answer to "continue the regular queue when the focus has ended"
    // Left out = the default, off (pause and ask).
    const cweRaw = val('--continue-when-empty');
    const cwe = cweRaw == null ? undefined : { on: true, off: false }[String(cweRaw).toLowerCase()];
    if (cweRaw != null && cwe === undefined) die(`--continue-when-empty must be on or off (got ${cweRaw})`);
    const r = edit((queue) => {
      const s = L.setFocus(queue, {
        order,
        rest: rest ?? undefined,
        to: val('--to') ?? null,
        name: val('--name') ?? null,
        drag_with_dependencies: !a.includes('--without-dependencies'),
        set_by: val('--by') ?? null,
        continue_when_empty: cwe,
      });
      if (s.error.length) die(`Focus not changed:\n  ${s.error.join('\n  ')}`);
      return { s, text: L.focusText(queue) };
    });
    console.log(`Focus set: ${r.text}`);
    for (const x of r.s.warnings) console.log(`WARNING: ${x}`);
  } else if (under === 'save') {
    // The plan view on the board saves the focus and the pause changes (the "Waiting" column) in ONE change, all or
    // nothing (queueLogic.saveFocusPlan). --dry computes on a copy and writes nothing; --expect-changed refuses with
    // exit 6 when the queue has changed after the preview; --json answers with one JSON line (for the board).
    const file = val('--file');
    if (!file)
      die('focus save --file <plan.json> [--dry] [--expect-changed <iso>] [--json] [--by "..."]');
    let input;
    try {
      input = SF.parseJson(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      die(`could not read ${file}: ${e?.message ?? e}`);
    }
    const json = a.includes('--json');
    const now = new Date().toISOString();
    const plan = { ...input, set_by: val('--by') ?? input?.set_by ?? null };
    const errorOut = (s) => {
      if (!json) die(`Focus not changed:\n  ${s.join('\n  ')}`);
      console.log(JSON.stringify({ ok: false, error: s }));
      if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
      process.exit(1);
    };
    const answer = (queue, r, dry) => {
      if (json)
        console.log(
          JSON.stringify({
            ok: true,
            dry,
            changed: queue.changed ?? null,
            focus: r.focus,
            removed: r.removed,
            paused: r.paused,
            still: r.still,
            warnings: r.warnings,
            // T-B: the changelog entry of a save (null for a dry run, or when nothing was logged).
            log: r.log ?? null,
          }),
        );
      else {
        console.log(
          `${dry ? 'Dry run (nothing written): ' : ''}` +
            (r.focus ? `focus ${L.focusText({ ...queue, focus: r.focus })}` : 'no focus') +
            `${r.paused.length ? ` · pause: ${r.paused.join(', ')}` : ''}` +
            `${r.still.length ? ` · continues: ${r.still.join(', ')}` : ''}`,
        );
        for (const x of r.warnings) console.log(`WARNING: ${x}`);
      }
    };
    if (a.includes('--dry')) {
      const queue = read();
      checkExpect(queue);
      const r = L.saveFocusPlan(L.cloneJson(queue), plan, now);
      if (r.error.length) errorOut(r.error);
      answer(queue, r, true);
    } else {
      let after = null;
      let entry = null;
      const r = edit((queue) => {
        checkExpect(queue);
        // T-B: the save is one changelog entry (the focus fields as `focus: true` changes, the same form focus add and
        // focus clean write, plus the tasks and the project register), so queue.mjs undo --nr takes it back. Only when a
        // focus is there before and after: setting up or removing the whole focus is not logged (undo cannot rebuild it).
        const was = L.cloneJson({ focus: queue.focus ?? null, tasks: queue.tasks ?? [], projects: queue.projects ?? {} });
        const s = L.saveFocusPlan(queue, plan, now);
        if (s.error.length) errorOut(s.error);
        if (was.focus && queue.focus) {
          const fields = new Set([...Object.keys(was.focus), ...Object.keys(queue.focus)]);
          const changes = [];
          for (const field of fields)
            if (!L.equalValue(was.focus[field] ?? null, queue.focus[field] ?? null))
              changes.push({
                focus: true,
                field,
                before: L.cloneJson(was.focus[field] ?? null),
                after: L.cloneJson(queue.focus[field] ?? null),
              });
          changes.push(...L.bulkDiff({ tasks: was.tasks, projects: was.projects }, queue));
          entry = L.logChange(queue, { by: val('--by') ?? null, action: 'focus save', changes, now });
        }
        after = queue;
        return s;
      });
      answer(after, { ...r, log: entry?.nr ?? null }, false);
    }
  } else if (under === 'evaluate') {
    // The evaluation of each stage (queueLogic.evaluateFocusStep), with the rests and suggestions.
    const queue = read();
    const ev = L.evaluateFocusStep(queue);
    if (a.includes('--json')) {
      console.log(JSON.stringify({ ok: true, focus: !!queue.focus, stages: ev }));
    } else if (!ev.length) console.log('No focus set (ravenseat focus set ...).');
    else {
      const max = a.includes('--all') ? Infinity : 10;
      for (const t of ev) {
        console.log(
          cut(
            `T${t.index + 1} ${t.title} (${t.stage}): ${t.status} · ${t.open} open · ${t.ready} ready · ` +
              `${t.min_left} min left${t.rests.length ? ` · ${t.rests.length} rest(s)` : ''}`,
            WIDTH,
          ),
        );
        for (const r of t.rests.slice(0, max)) console.log(cut(`    ${L.restText(r)}`, WIDTH));
        if (t.rests.length > max) console.log(`    … and ${t.rests.length - max} more (--all shows all)`);
      }
      const done = ev.filter((t) => t.status === 'done').length;
      if (done) console.log(`${done} step(s) are done: ravenseat focus clean takes them out.`);
    }
  } else if (under === 'clean') {
    // Takes out the stages with status done (queueLogic.cleanFocus); --dry computes without writing.
    const dry = a.includes('--dry');
    const r = dry
      ? L.cleanFocus(L.cloneJson(read()), { by: byName(), dry: true })
      : edit((queue) => L.cleanFocus(queue, { by: byName() }));
    if (dry) console.log(`Dry run (nothing written): ${r.taken_out.length} step(s) would be taken out.`);
    if (!r.taken_out.length) console.log('No done focus steps to take out.');
    for (const l of L.focusCleanLines(r)) console.log(l);
    if (r.entry) console.log(`Changelog no. ${r.entry.nr}; undo: ravenseat undo`);
  } else if (under === 'add' || under === 'remove') {
    // B20: one step added or taken out in place (queueLogic.addFocusStep / removeFocusStep). A bare task id is
    // task:<id>. One changelog entry, so `ravenseat undo` takes it back. Exit 1 with nothing changed on an error.
    // B21: add takes several steps (they go in together at --at, one entry), and both take --json (one JSON line, for
    // the board) and --expect-changed (exit 6 when the queue changed after the board's preview).
    const words = positional(2, ['--at', '--by', '--expect-changed']);
    const json = a.includes('--json');
    const fail = (errors, code = 1) => {
      if (!json) die(`Focus not changed:\n  ${errors.join('\n  ')}`, code);
      console.log(JSON.stringify({ ok: false, error: errors }));
      if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
      process.exit(code);
    };
    if (under === 'add' ? !words.length : words.length !== 1)
      fail([
        under === 'add'
          ? 'focus add <step|id> [<step|id> ...] [--at <n>] needs at least one step'
          : `focus remove <step|id> takes exactly one step (got ${words.length})`,
      ]);
    const at = under === 'add' ? val('--at') : null;
    if (under === 'add' && a.includes('--at') && at == null) fail(['--at needs a number (1 = first step)']);
    const r = edit((queue) => {
      checkExpect(queue);
      const s =
        under === 'add'
          ? L.addFocusStep(queue, words.length === 1 ? words[0] : words, { at, by: byName() })
          : L.removeFocusStep(queue, words[0], { by: byName() });
      if (s.error.length) fail(s.error);
      return { s, text: L.focusText(queue) };
    });
    if (json) {
      console.log(
        JSON.stringify({
          ok: true,
          noop: !!r.s.noop,
          message: r.s.message ?? null,
          stage: r.s.stage ?? null,
          stages: r.s.stages ?? (r.s.stage ? [r.s.stage] : []),
          index: r.s.index ?? null,
          entry: r.s.entry?.nr ?? null,
          focus: r.text,
          warnings: r.s.warnings ?? [],
        }),
      );
      return;
    }
    if (r.s.noop) console.log(`${r.s.message}.`);
    else {
      console.log(
        `${under === 'add' ? 'Added' : 'Removed'} ${(r.s.stages ?? [r.s.stage]).join(', ')} ` +
          `(${under === 'add' ? 'now step' : 'was step'} ${r.s.index + 1}). Focus: ${r.text}`,
      );
      if (r.s.skipped?.length) console.log(`Already in the focus, left as they are: ${r.s.skipped.join(', ')}`);
      if (r.s.entry) console.log(`Changelog no. ${r.s.entry.nr}; undo: ravenseat undo`);
    }
    for (const x of r.s.warnings ?? []) console.log(`WARNING: ${x}`);
  } else if (under === 'off') {
    const oldOne = edit((queue) => L.removeFocus(queue));
    console.log(
      oldOne
        ? 'Focus removed: the queue is ranked as before (score and projectBonus).'
        : 'No focus was set.',
    );
  } else if (under && !under.startsWith('--')) {
    die(
      'focus | focus set <step> [<step> ...] [--rest wait|fill] [--to <date>] [--name "..."] [--without-dependencies] [--continue-when-empty on|off] | focus add <step|id> [--at <n>] | focus remove <step|id> | focus evaluate [--json] | focus clean [--dry] | focus off',
    );
  } else {
    const queue = read();
    if (!queue.focus) {
      console.log(
        'No focus set: the queue is ranked by score and projectBonus.\n' +
          'Set: ravenseat focus set area:<oid> project:<pid> feature:<pid>/<name> ... [--rest wait|fill] [--to <date>]' +
          ' [--continue-when-empty on|off]\n' +
          `Outside a new focus (without --rest): ${L.focusRestDefault()} (default)\n` +
          `When a focus has ended: continue when empty: ${L.focusContinues(queue).setting ? 'on' : 'off'} ` +
          '(default; --continue-when-empty on|off per focus)',
      );
    } else {
      const uncommitted = uncommittedPaths();
      const canStart = L.selectNext(queue, Date.now(), { uncommitted });
      const st = L.focusStatus(queue, { canStart: canStart.map((v) => v.id) });
      console.log(cut(`FOCUS${st.name ? ` "${st.name}"` : ''}: ${st.text}`, WIDTH));
      const f = queue.focus;
      console.log(
        `  set ${f.from ?? '?'}${f.set_by ? ` by ${f.set_by}` : ''}` +
          ` · drag along dependencies: ${f.drag_with_dependencies === false ? 'no' : 'yes'}` +
          `${st.expired ? ' · EXPIRED' : ''}${st.not_started ? ' · not started yet' : ''}` +
          `${st.finished ? ' · FINISHED' : ''}${st.finished_at ? ` (finished ${st.finished_at})` : ''}`,
      );
      // The setting "continue the regular queue when the focus is empty" and where it comes from.
      const cw = st.continue_when_empty;
      console.log(
        `  continue when empty: ${cw.setting ? 'on' : 'off'} (${cw.setting_from})` +
          `${cw.source === 'answer' ? ` · the owner answered continue (${cw.from.replace(/^owner answer /, '')})` : ''}` +
          `${st.halted ? ' · QUEUE PAUSED' : ''}`,
      );
      // Information only (lib/logic/focus.js focusProgress); a focus set before it was kept has no such line.
      if (st.progress) console.log(`  since it was set: ${st.progress.text}`);
      if (st.active) {
        // Done stages and stages with only rests are marked (the details: ravenseat focus evaluate).
        const ev = L.evaluateFocusStep(queue);
        const mark = (e) =>
          e?.status === 'done'
            ? ' · DONE (ravenseat focus clean)'
            : e?.status === 'done-with-rests'
              ? ` · DONE WITH ${e.rests.length} REST(S) (ravenseat focus evaluate)`
              : '';
        st.per_step.forEach((t, i) =>
          console.log(
            cut(
              `  T${i + 1} ${t.stage.padEnd(30)} ${t.waiting} waiting · ${t.readyOnes} ready · ${t.min_left} min left${mark(ev[i])}`,
              WIDTH,
            ),
          ),
        );
        console.log(
          `  ${st.readyOnes} ready in focus · ${st.inProgress} in progress · ${st.dragged_with} dragged along · ${st.can_start} can start now`,
        );
        const dragged = L.draggedWith(queue);
        if (dragged.size) {
          const list = [...dragged.entries()]
            .slice(0, 12)
            .map(([id, d]) => `${id} (T${d.stage + 1}, by ${d.by})`)
            .join(', ');
          console.log(
            cut(`  Dragged along: ${list}${dragged.size > 12 ? ` +${dragged.size - 12}` : ''}`, WIDTH),
          );
        }
        if (st.ownerQuestion.length)
          console.log(
            cut(
              `  Owner questions in focus: ${st.ownerQuestion
                .slice(0, 5)
                .map((s) => `${s.sp} (${s.tasks})`)
                .join(' · ')}`,
              WIDTH,
            ),
          );
        console.log('NEXT UP:');
        if (!canStart.length) console.log('  nothing can start now (see show and state)');
        for (const v of canStart)
          console.log(
            cut(
              `  ${v.id.padEnd(12)} ${String(v.class ?? '?').padEnd(3)} ${`${v.estimate} min`.padEnd(8)} prio ${v.score}  ${L.stepText(v)}`,
              WIDTH,
            ),
          );
      }
      if (st.notice) console.log(`NOTICE: ${st.notice}`);
    }
  }
}

/**
 * A task in review is held or continued only by the owner or the orchestrator (REVIEW-HOLD-1, lib/logic/reviewHold.js):
 * refused from inside a track worktree whatever --by says (the push guard also denies park and continue to queue
 * agents, and the logic refuses an agent --by). Null when allowed, else the refusal.
 */
function reviewHoldFromTrack(queue, ids, what) {
  const track = queueBranchId();
  if (!track) return null;
  const review = ids.filter((id) => queue.tasks?.find((o) => o.id === id)?.status === RH.HOLD_STATUS);
  return review.length
    ? `${what} of a task in review (${review.join(', ')}) cannot be run from inside a track worktree (${track}): ` +
        'only the owner or the orchestrator holds or continues a review task.'
    : null;
}

/** The --reason of park and pause, with the plugin's name when a plugin writes it. */
const reasonGiven = () => require('./lib/pluginActions.js').signedText(PLUGIN_BY, val('--reason'));

/** `ravenseat park` (the usage is at the top of queue.mjs). */
export function cmdPark() {
  const ids = positional(1, ['--reason', '--to', '--by', '--expect-changed']);
  const r = editLogged('park', (queue) => {
    const fromTrack = reviewHoldFromTrack(queue, ids, 'park');
    if (fromTrack) die(`Nothing parked: ${fromTrack}`);
    const s = L.park(queue, ids, {
      by: val('--by'),
      reason: reasonGiven(),
      to: val('--to') ?? null,
    });
    if (s.error.length) die(`Nothing parked:\n  ${s.error.join('\n  ')}`);
    return s;
  });
  const until = `stays until ravenseat continue${val('--to') ? ' or the date' : ''}`;
  const parkedOnly = r.parked.filter((id) => !(r.held ?? []).includes(id));
  if (parkedOnly.length) console.log(`Parked (${until}): ${parkedOnly.join(', ')}`);
  // A held review task: the status stays review; it does not count against maxReview, and merges skip it.
  if (r.held?.length)
    console.log(
      `Held in review (${until}; not counted against maxReview, skipped by merge --batch, auto-merge and the ` +
        `suggested merge order, and merge <id> refuses): ${r.held.join(', ')}`,
    );
  for (const x of r.warnings) console.log(`WARNING: ${x}`);
  // PARK-DEP-CHECK-1: the open tasks that now wait on a parked one (directly or through a chain), one line each.
  const PDC = require('./lib/logic/validate.js');
  for (const l of PDC.parkedDependentsLines(parkedOnly, read().tasks ?? [], { cli: CLI })) console.log(l);
  if (undoHint()) console.log(undoHint());
}

/** `ravenseat continue` (the usage is at the top of queue.mjs). */
export function cmdContinue() {
  const ids = positional(1, ['--by', '--expect-changed']);
  const r = editLogged('continue', (queue) => {
    const fromTrack = reviewHoldFromTrack(queue, ids, 'continue');
    if (fromTrack) die(`Nothing changed: ${fromTrack}`);
    // PARK-MERGE-1A: a hand continue; an auto park taken off is not parked again while the same wait is open.
    const s = L.continue(queue, ids, { by: val('--by') ?? null, byHand: true });
    if (s.error.length) die(`Nothing changed:\n  ${s.error.join('\n  ')}`);
    return s;
  });
  if (r.still.length) console.log(`Off hold: ${r.still.join(', ')}`);
  if (r.notParked.length) console.log(`Was not parked: ${r.notParked.join(', ')}`);
  // PARK-RELEASE-1: a file another active task owns now is never taken; the task waits with the blocker named.
  for (const l of L.waitsLines(r.waits, { cli: CLI, tasks: read().tasks })) console.log(l);
  // PARK-REENTRY-1 fix round 1 (M1): a task taken off hold comes back on an up-to-date branch (cli/run.mjs reenterTasks:
  // clean = the base merged in, conflict = merge_conflict with the paths; never a dirty worktree or the main checkout).
  if (r.still.length) reenterTasks(r.still);
  if (undoHint()) console.log(undoHint());
  // SLOT-FREE-1 fix round 3 (M1): a continued review task takes its slot back, also when the slots are full. One
  // warning line then (run.mjs overSlotWarning has the same wording); no hard cap.
  try {
    const over = L.spaceUse(read()).overLine;
    if (over) console.log(`WARNING: ${over} Nothing new starts until it drops.`);
  } catch {
    // error-ignored: only a hint; the continue itself is done
  }
}

/**
 * `ravenseat pause --drain [--reason "..."]` (IN-18): the queue-wide drain. Stored as queue.drain { since, reason, by }
 * in the queue file (the store the project pause uses), so it survives a compaction and a new orchestrator session.
 * fill, next and start then start nothing new (logic/guards.js drainGuard, exit 15; start --force passes it); receive,
 * review, merge, fix rounds and continuations go on. Friction note: it stops nothing that runs, and it is off until the
 * owner asks (no setting: it is a command). Pausing again keeps the first `since` and takes the new reason.
 */
export function cmdPause() {
  if (a.includes('--merges')) return pauseMerges();
  if (!a.includes('--drain'))
    die(
      `pause --drain [--reason "..."]: stop starting new tracks and let the running ones finish (${CLI} resume lifts it). ` +
        `pause --merges [--reason "..."]: only merges wait while a push is tested (${CLI} pause --merges --off lifts it); with --task <id> only that task's automatic merge waits.`,
    );
  const reason = reasonGiven()?.trim() || null;
  const d = edit((queue) => {
    const was = L.drainOf(queue);
    queue.drain = { since: was?.since ?? new Date().toISOString(), reason: reason ?? was?.reason ?? null, by: byName() };
    return queue.drain;
  });
  const running = read().tasks.filter((o) => ['running', 'review', 'picked'].includes(o.status)).length;
  console.log(
    `${L.drainLine({ drain: d }, CLI)} Nothing new starts; ${running} running track(s) go on (receive, review, merge, fix rounds).`,
  );
}

/**
 * `ravenseat pause --merges [--reason "..."]` / `pause --merges --off` (MERGE-HOLD-1, logic/guards.js mergeHoldOf):
 * only merges wait while a push is tested; everything else runs. Stored as queue.merge_hold { since, until, reason, by };
 * setting it again keeps the first `since` and the new reason, and moves `until` to MERGE_HOLD_MS from now.
 */
function pauseMerges() {
  if (a.includes('--task')) return pauseTaskMerge();
  if (a.includes('--off')) {
    const { was, tasks } = edit((queue) => {
      const h = L.mergeHoldOf(queue);
      // Per-task holds that cannot be read go here: this is the command that clears them.
      const kept = holdStore(queue);
      const live = kept.ok ? liveHolds(queue, kept.tasks) : {};
      setHolds(queue, {}, live);
      return { was: h, tasks: Object.keys(live) };
    });
    const still = tasks.length ? ` still held back by --task: ${tasks.join(' ')}.` : '';
    if (!was) console.log(`Merges are not held; nothing changed.${still}`);
    else console.log(`Merge hold lifted (it was on since ${String(was.since).slice(0, 16).replace('T', ' ')} UTC). Merges go again.${still}`);
    return;
  }
  const reason = reasonGiven()?.trim() || null;
  const now = Date.now();
  const h = edit((queue) => {
    const was = L.mergeHoldOf(queue, now);
    const tasks = queue.merge_hold?.tasks; // the holds on one task stand beside it
    queue.merge_hold = {
      since: was?.since ?? new Date(now).toISOString(),
      until: new Date(now + L.MERGE_HOLD_MS).toISOString(),
      reason: reason ?? was?.reason ?? null,
      by: byName(),
      ...(tasks === undefined ? {} : { tasks }),
    };
    return queue.merge_hold;
  });
  console.log(
    `${L.mergeHoldLine({ merge_hold: h }, CLI, now)} Only merges wait; fill, start, receive, reviews, resume and continue go on.`,
  );
}

const plain = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const UNREAD_HOLD = 'its merge hold cannot be read';

/** The holds on single tasks, queue.merge_hold.tasks { <id>: { since, reason, by } }; ok false when they cannot be read. */
function holdStore(queue) {
  const h = queue?.merge_hold;
  if (h == null) return { ok: true, tasks: {} };
  if (!plain(h) || (h.tasks !== undefined && !plain(h.tasks))) return { ok: false, tasks: {} };
  return { ok: true, tasks: h.tasks ?? {} };
}

/** The entries whose task still has something to hold: a merged, finished or removed task's entry goes at the next write. */
function liveHolds(queue, tasks) {
  const byId = new Map((queue.tasks ?? []).map((o) => [o.id, o]));
  return Object.fromEntries(Object.entries(tasks).filter(([id]) => byId.has(id) && taskMergeHold(queue, byId.get(id))));
}

/** Writes the record: `top` is the hold on every merge ({} for none), `tasks` the holds on single tasks; empty: no record. */
function setHolds(queue, top, tasks) {
  const next = { ...top, ...(Object.keys(tasks).length ? { tasks } : {}) };
  if (Object.keys(next).length) queue.merge_hold = next;
  else delete queue.merge_hold;
}

/**
 * MERGE-HOLD-TASK-1: why the automatic merges leave this task alone (`pause --merges --task <id>`), or null. Read by the
 * pulse's auto batch and merge of one (cli/pulse/act.mjs) and `run --once --auto-merge`; a merge typed by hand never asks,
 * and ends the hold: a merge after `since`, or a finished task, is no hold. One that cannot be read holds (fail closed).
 * It has no end time, since it waits for an answer. Pure.
 * @param {object} queue @param {{ id: string, status?: string, t_merge?: string }} task @returns {string|null}
 */
export function taskMergeHold(queue, task) {
  if (!task || task.status === 'done' || task.status === 'cancelled') return null;
  const store = holdStore(queue);
  if (!store.ok) return `${UNREAD_HOLD} (${CLI} pause --merges --off clears it)`;
  if (!Object.hasOwn(store.tasks, task.id)) return null;
  const h = store.tasks[task.id];
  const since = plain(h) && typeof h.since === 'string' ? Date.parse(h.since) : NaN;
  if (Number.isNaN(since)) return `${UNREAD_HOLD} (${CLI} pause --merges --off --task ${task.id} lifts it)`;
  const merged = Date.parse(task.t_merge ?? '');
  if (Number.isFinite(merged) && merged > since) return null;
  return `held back from automatic merge since ${h.since.slice(0, 16).replace('T', ' ')} UTC: ${h.reason ?? 'no reason given'} (${CLI} pause --merges --off --task ${task.id} lifts it)`;
}

/** `pause --merges [--off] --task <id> [--reason "<why>"]`: sets or lifts the hold on one task (taskMergeHold). */
function pauseTaskMerge() {
  const id = val('--task');
  if (!id || id.startsWith('--')) die('pause --merges: --task takes one task id.');
  const off = a.includes('--off');
  const reason = (reasonGiven() ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!off && (!reason || reason.startsWith('--'))) die('pause --merges --task needs --reason "<why>": the pulse shows it.');
  const line = edit((queue) => {
    const o = (queue.tasks ?? []).find((x) => x.id === id);
    if (!o) die(`pause --merges: no task ${id}; nothing changed.`);
    if (!off && (o.status === 'done' || o.status === 'cancelled')) die(`pause --merges: ${id} is ${o.status}; there is no merge to hold.`);
    const { ok, tasks } = holdStore(queue);
    if (!ok) die(`pause --merges: the holds on single tasks cannot be read; ${CLI} pause --merges --off clears them.`);
    const was = taskMergeHold(queue, o);
    const live = liveHolds(queue, tasks);
    const { tasks: _old, ...top } = queue.merge_hold ?? {};
    if (off) {
      delete live[id];
      setHolds(queue, top, live);
      return was ? `${id} is no longer held back; the next pulse may merge it.` : `${id} is not held back; nothing changed.`;
    }
    const since = was && !was.startsWith(UNREAD_HOLD) ? live[id].since : new Date().toISOString();
    setHolds(queue, top, { ...live, [id]: { since, reason, by: byName() } });
    return `MERGE HOLD ${id}: ${taskMergeHold(queue, o)}. A merge typed by hand still goes and ends the hold; other tasks merge as before.`;
  });
  console.log(line);
}

/** `ravenseat resume` with no id (IN-18): lifts the drain. `resume <id>` is the fix round or continuation (cli/run.mjs). */
export function cmdResumeQueue() {
  const was = edit((queue) => {
    const d = L.drainOf(queue);
    delete queue.drain;
    return d;
  });
  if (!was) console.log('The queue is not drained; nothing changed. (resume <id> continues a track.)');
  else console.log(`Drain lifted (it was on since ${String(was.since).slice(0, 16).replace('T', ' ')} UTC). Queue resumed: ${CLI} fill starts new tracks again.`);
}

/** `ravenseat rank` (the usage is at the top of queue.mjs). */
export function cmdRank() {
  // ---- Block moves ----
  // Moves tasks together within the focus stage and keeps the order they had among themselves (queueLogic.rankBlock), by
  // writing new priority_bonus values in one edit-many (all or nothing).
  const ids = positional(1, ['--over', '--under', '--by', '--expect-changed']);
  const space = {
    top: a.includes('--top'),
    bottom: a.includes('--bottom'),
    over: val('--over') ?? null,
    under: val('--under') ?? null,
  };
  const now = new Date().toISOString();
  // --json gives the answer (and the errors) as JSON for the board, like edit-many --json.
  const json = a.includes('--json');
  const no = (error) => {
    if (!json) die(`Nothing moved:\n  ${error.join('\n  ')}`);
    console.log(JSON.stringify({ ok: false, error }));
    if (hasLock) fs.rmSync(LOCK, { recursive: true, force: true });
    process.exit(1);
  };
  const compute = (queue) => {
    const rb = L.rankBlock(queue, ids, space, Date.parse(now));
    if (rb.error.length) no(rb.error);
    const tasks = Object.entries(rb.changes).map(([id, t]) => ({ id, priority_bonus: t }));
    return { rb, tasks };
  };
  if (a.includes('--dry')) {
    const queue = read();
    checkExpect(queue);
    const { rb, tasks } = compute(queue);
    const s = L.editMany(queue, tasks, { by: byName(), now, dry: true });
    if (s.error.length) no(s.error);
    if (json)
      console.log(
        JSON.stringify({
          ok: true,
          dry: true,
          changed: queue.changed ?? null,
          changes: s.changes,
          warnings: rb.warnings,
        }),
      );
    else {
      console.log(
        `Dry run (nothing written): ${s.changes.length} priorit(ies) changed. The queue's version: ${queue.changed ?? '(none)'}`,
      );
      for (const l of L.diffLines(s.changes)) console.log(`  ${l}`);
      for (const x of rb.warnings) console.log(`WARNING: ${x}`);
    }
  } else {
    const r = editLogged('rank', (queue) => {
      const { rb, tasks } = compute(queue);
      const s = L.editMany(queue, tasks, { by: byName(), now });
      if (s.error.length) no(s.error);
      return { ...s, warnings: rb.warnings };
    });
    if (json) {
      console.log(
        JSON.stringify({
          ok: true,
          changed: r.changed,
          changes: r.changes,
          warnings: r.warnings,
          log: lastEntry?.nr ?? null,
        }),
      );
      process.exit(0);
    }
    const where = space.top
      ? 'at the top of the step'
      : space.bottom
        ? 'at the bottom of the step'
        : space.over
          ? `right above ${space.over}`
          : `right below ${space.under}`;
    console.log(`Moved ${r.changed.length} task(s) ${where}: ${r.changed.join(', ')}`);
    for (const x of r.warnings) console.log(`WARNING: ${x}`);
    if (undoHint()) console.log(undoHint());
  }
}
