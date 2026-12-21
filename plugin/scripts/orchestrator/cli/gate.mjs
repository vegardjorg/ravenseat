// =============================================================
// cli/gate.mjs: `ravenseat gate`: a known bug that can happen again becomes a gate task.
//
//   ravenseat gate "<failure class>" [--from <task>] [--where <file:line>] [--detail "..."]
//   ravenseat gate list
//
// ravenseat receive calls proposeGate for a `GATE <failure class>` line in track-result.md. The rules (the setting
// gates.fromKnownBugs, the cap, the same class again) are in lib/knownBugGate.js. A proposal never starts by itself.
// =============================================================

import fs from 'node:fs';

import { a, CONFIG, CLI, die, edit, FILE, FOLDER, git, read, require, val } from './context.mjs';
import { addTask, ensureProject } from './kickstart.mjs';
import { detectedStacks, guardDirOf, guardRecord } from './inspection.mjs';

const G = require('./lib/knownBugGate.js');
const QA = require('./lib/queueArchive.js');

/** The gate tasks' readers see the archive too (ARCHIVE-GATE-1): a cancelled gate task there still counts as declined. */
const queueWithArchive = () => QA.withArchive(read(), FOLDER);

/**
 * Applies the setting and the rules to one failure class. Returns the line to show, or null when the setting is off.
 * @param {{ title: string, from?: string, where?: string, detail?: string, class?: string }} bug  `class`: the taxonomy
 *   id of a GATE line in the new form (lib/findingLine.js), so the mission records the guard with --class (ROADMAP 0t)
 */
export function proposeGate({ title: raw, from, where, detail, class: cls = null }) {
  const title = G.cleanTitle(raw);
  const mode = G.modeOf(CONFIG);
  const queue = queueWithArchive();
  const d = G.decide({ title, tasks: queue.tasks, mode });
  if (d.action === 'off') return null;
  if (d.action === 'exists') return `Gate: ${d.task.id} already covers "${title}". A bug in that class again means the check needs a look.`;
  if (d.action === 'declined') return `Gate: ${d.task.id} for "${title}" was cancelled, so it is not proposed again.`;
  if (d.action === 'full')
    return `Gate: not proposed, because ${G.MAX_OPEN} gate tasks are already open or ${G.SHARED_MAX} proposals (gate and inspection) wait for you. Approve or cancel one first (${CLI} gate list, ${CLI} inspection). The bug was: ${title}.`;
  if (d.action === 'extend') {
    const changed = edit((q) => {
      const o = q.tasks.find((x) => x.id === d.task.id);
      if (o?.status === 'picked') return false; // a running track has already read its mission
      const mission = o && G.extendedMission(o, { from, where, detail });
      if (!mission) return false;
      o.mission = mission;
      return true;
    });
    return `Gate: ${d.task.id} already covers "${title}"${changed ? ', and the new place was added to it' : ''}.`;
  }
  ensureProject();
  const rawArea = where ? String(where).trim().replace(/\\/g, '/').replace(/:\d+(?::\d+)?$/, '') : '';
  const area = cls ? (rawArea && /^(?!-)[\w./@+-]{1,200}$/.test(rawArea) ? rawArea : '*') : null;
  const task = {
    ...G.gateTask({
      id: G.nextId([...queue.tasks, ...Object.keys(queue.archived ?? {}).map((id) => ({ id }))]),
      title,
      whole: G.plainLine(raw),
      from,
      where,
      detail,
      record: { ...guardRecord(), class: cls, ...(area ? { area } : {}) },
      stacks: detectedStacks(),
      guardDir: guardDirOf(),
    }),
    ...projectField(),
  };
  const r = addTask(task, { approved: mode === 'auto' });
  if (!r.ok) return `Gate: could not add the task: ${r.output}`;
  const note = ignoredNote([...task.owned_files, guardRecord().registryFile]); // the registry is no longer owned (FB-1 #70)
  return (
    (mode === 'auto'
      ? `Gate: ${task.id} added and approved (gates.fromKnownBugs is auto). About ${task.content_min} min of agent work: ${title}.`
      : `Gate: ${task.id} proposed: ${title}. About ${task.content_min} min of agent work. ${CLI} approve ${task.id} (or Approve on the board) lets it run; ${CLI} set ${task.id} cancelled declines it.`) +
    (note ? ` ${note}` : '')
  );
}

/**
 * IN-10b #54: the note when a gate task's file would be git-ignored (the guard registry in a local data folder): the
 * gate is recorded there, so it would not travel with the code to other clones or CI. null when nothing is ignored or
 * git cannot tell. Friction: none (part of the proposal line, one git call per file).
 */
export function ignoredNote(files) {
  const ignored = (Array.isArray(files) ? files : []).filter((f) => f && git(['check-ignore', '-q', '--', f]) !== null);
  if (!ignored.length) return null;
  return `NB: ${ignored.join(', ')} is in a git-ignored folder, so the gate will not travel with the code (other clones and CI do not get it); commit the file, or move the registry (inspection.registryFile).`;
}

/**
 * IN-10b #54: the line for a GATE line whose place the delivery already tests (lib/knownBugGate.js coveringTest): a
 * recommendation instead of a proposal waiting on the owner, with the command that proposes it anyway.
 */
export function coveredLine({ title, where, from, test }) {
  const t = G.cleanTitle(title);
  const note = ignoredNote([guardRecord().registryFile]);
  return (
    `Gate: not proposed for "${t}" @ ${where}: ${test} in this delivery tests that file. Recommendation: no gate task; ` +
    `the regression test guards this place. To propose it anyway: ${CLI} gate "${t}" --from ${from} --where ${where}.` +
    (note ? ` ${note}` : '')
  );
}

/** The project for a full-mode task (lite fills its own). */
function projectField() {
  return read().projects?.cicd ? { project: 'cicd' } : {};
}

function list() {
  const gates = (queueWithArchive().tasks ?? []).filter((o) => o.labels?.includes('gate'));
  if (!gates.length) return console.log('No gate tasks yet.');
  for (const o of gates) console.log(`${o.id.padEnd(10)} ${String(o.status).padEnd(10)} ${o.title}`);
}

/** `ravenseat gate ...` (the usage is at the top of queue.mjs). */
export function cmdGate() {
  if (!fs.existsSync(FILE)) die(`The queue does not exist yet, so a task has nowhere to go. Run: ${CLI} init`);
  if (a[1] === 'list') return list();
  const title = a[1];
  if (!title || title.startsWith('--')) die(`Use: ${CLI} gate "<failure class>" [--from <task>] [--where <file:line>] [--detail "..."] | ${CLI} gate list`);
  const option = (name) => (a.includes(name) ? val(name) : undefined);
  const line = proposeGate({ title, from: option('--from'), where: option('--where'), detail: option('--detail') });
  console.log(line ?? 'gates.fromKnownBugs is off in queue.config.json, so nothing was added.');
}
