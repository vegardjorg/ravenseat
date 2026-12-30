// =============================================================
// cli/direction.mjs: `ravenseat direction`, the project's direction (lib/projectDirection.js). The usage is in USAGE.
//
// The text, the record and the proposed changes are the main tree's, also when a track asks. Every write is refused from
// a track worktree whatever --by says, as `ravenseat catalog accept` is, and approving needs --by owner.
//
// Used by: queue.mjs and, through it, the board (queue-board/api/direction.mjs).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { a, CLI, CONFIG, die, FILE, FOLDER, LM, MAIN_TREE, positional, queueBranchId, readPlans, readQueueForPlan, require, SF, val } from './context.mjs';
import { decisionIds } from './catalog.mjs';
import { addTask, ensureProject } from './kickstart.mjs';
import { trackBranchHere } from './settings.mjs';

const D = require('./lib/projectDirection.js');
const USAGE = `${CLI} direction [show] [--json] | map [--approved] | approve --by owner | accept <change> | decline <change> | save --file <json> [--approve --by owner]`;
const place = { tree: MAIN_TREE, folder: FOLDER };

function notFromTrack(what) {
  const track = trackBranchHere() ?? queueBranchId();
  if (track) die(`${CLI} direction ${what} cannot be run from inside a track worktree (${track}): the project direction is the owner's. Ask the owner (ravenseat question).`);
}

/** Runs a write of the lib; a refusal ends the command with its sentence. */
function written(fn) {
  try {
    return fn();
  } catch (e) {
    die(e.code === 'EOWNER' ? `${e.message} From chat: --by owner with the owner's chat line in --owner-said passes it.` : e.message);
  }
}

/** What a mapping could read in the main tree. A part that cannot be read counts as nothing there. */
function readable() {
  const attempt = (fn, none) => {
    try {
      return fn();
    } catch {
      return none; // error-ignored: the other sources still count, and the mapping only reads
    }
  };
  return D.canMap({
    names: attempt(() => fs.readdirSync(MAIN_TREE), []),
    description: attempt(() => SF.parseJson(fs.readFileSync(path.join(MAIN_TREE, 'package.json'), 'utf8')).description, ''),
    plans: attempt(() => readPlans().entries.length, 0),
    decisions: attempt(() => decisionIds(MAIN_TREE)?.size ?? 0, 0),
  });
}

const view = () => ({ ...D.readDirection(place), mapping: D.mappingTask(readQueueForPlan().tasks), canMap: readable() });

function show() {
  const d = view();
  if (a.includes('--json')) return console.log(JSON.stringify({ ok: true, ...d }));
  if (d.file.error) console.log(`WARN ${d.file.error}`);
  const says = {
    none: `No project direction yet. Write it in ${d.file.path}${d.canMap ? `, or let an agent draft it: ${CLI} direction map` : ''}.`,
    draft: `A draft, not used before you approve it: ${CLI} direction approve --by owner`,
    approved: `Approved ${d.at}.`,
  };
  console.log(says[d.state]);
  if (d.mapping) console.log(`The mapping task ${d.mapping.id} is ${d.mapping.status}.`);
  for (const f of D.FIELDS) if (d.state !== 'none') console.log(`\n${f.heading}\n${d.fields[f.key] || '(empty)'}`);
  if (d.changed.length) console.log(`\n${d.file.path} has changed since (${d.changed.join(', ')}). The approved text above stays in use until you approve the change: ${CLI} direction approve --by owner`);
  for (const p of d.proposals) console.log(`\nProposed change ${p.id} (${p.key}):\n${p.shown}\n${CLI} direction accept ${p.id}, or decline ${p.id}`);
}

function map() {
  notFromTrack('map');
  if (!fs.existsSync(FILE)) die(`The queue does not exist yet. Run: ${CLI} init`);
  const queue = readQueueForPlan();
  const now = D.mappingTask(queue.tasks);
  if (now) return console.log(`Not added: ${now.id} is already there (${now.status}).`);
  const { proposal } = D.filesIn(MAIN_TREE);
  const target = path.relative(MAIN_TREE, proposal).split(path.sep).join('/');
  if (!readable()) die(`There is nothing to map yet: no README, description, plan or decision. Write the direction in ${path.posix.dirname(target)}/${D.FILE}.`);
  // The agent delivers the draft in a commit, which an ignored folder never gets into.
  if (spawnSync('git', ['-C', MAIN_TREE, 'check-ignore', '-q', target], { windowsHide: true }).status === 0)
    die(`git ignores ${target}, so an agent cannot deliver a draft there. Write the direction in ${path.posix.dirname(target)}/${D.FILE} yourself.`);
  ensureProject();
  const task = { ...D.mapTask({ ids: (queue.tasks ?? []).map((o) => String(o.id)), target, exists: fs.existsSync(proposal) }), ...(LM.isLite(CONFIG) ? {} : { project: 'cicd' }) };
  const approved = a.includes('--approved');
  const r = addTask(task, { approved });
  if (!r.ok) die(r.output);
  console.log(r.output);
  console.log(`About ${task.content_min} min of agent work, and it uses tokens. It writes a draft for you to edit. ${approved ? `${CLI} set ${task.id} cancelled takes it out.` : `${CLI} approve ${task.id} (or Approve on the board) lets it run.`}`);
}

function approve() {
  notFromTrack('approve');
  const d = D.readDirection(place);
  const now = written(() => D.change(place, { approve: true, by: val('--by') ?? '', expect: val('--expect') ?? d.file.version }));
  if (now.state !== 'approved') return console.log(`${now.file.path} is empty, so no direction is approved now.`);
  console.log(`Approved. Wishes are now assessed against this text.\n\n${D.forModel(now)}\n\nCommit ${now.file.path} yourself. A later change to it needs a new approval; until then this text stays in use.`);
}

function save() {
  notFromTrack('save');
  const file = val('--file');
  if (!file) die(USAGE);
  const x = written(() => SF.parseJson(fs.readFileSync(file, 'utf8')));
  const fields = Object.fromEntries(D.FIELDS.filter((f) => typeof x?.fields?.[f.key] === 'string').map((f) => [f.key, x.fields[f.key]]));
  const now = written(() =>
    D.change(place, { fields, expect: x?.expect ?? null, settle: Array.isArray(x?.settle) ? x.settle.map(String) : [], approve: a.includes('--approve'), by: val('--by') ?? '' }));
  console.log(`Saved ${now.file.path}${a.includes('--approve') ? ' and approved it' : ''}. Commit the file yourself.`);
}

function answer(accept) {
  const what = accept ? 'accept' : 'decline';
  notFromTrack(what);
  const id = positional(2, ['--expect'])[0];
  if (!id) die(USAGE);
  const expect = val('--expect') ?? D.readDirection(place).file.version;
  const now = written(() => D.answerProposal(place, { id, accept, expect }));
  console.log(accept ? `The change is in ${now.file.path}. It is not used before you approve the text.` : 'Declined. The text stays as it is.');
}

export function cmdDirection() {
  const sub = a[1];
  if (!sub || sub === 'show' || sub === '--json') return show();
  if (sub === 'map') return map();
  if (sub === 'approve') return approve();
  if (sub === 'accept' || sub === 'decline') return answer(sub === 'accept');
  if (sub === 'save') return save();
  die(USAGE);
}
